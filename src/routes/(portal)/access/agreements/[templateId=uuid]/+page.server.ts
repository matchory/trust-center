import { fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { parseAgreementBody } from '#lib/markdown/subset.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { agreementOwed } from '#lib/server/access/grants.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaTemplate, ndaTemplateTranslation } from '#lib/server/db/schema/index.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
import { recordAcceptance, VersionMoved } from '#lib/server/nda/acceptance.ts';
import { activateGrants } from '#lib/server/nda/activation.ts';
import { acceptanceScope } from '#lib/server/nda/settings.ts';
import { renderRecord, storeRecord } from '#lib/server/nda/record.ts';
import { effectiveVersion } from '#lib/server/nda/templates.ts';
import type { EffectiveVersion } from '#lib/server/nda/templates.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { getStorage } from '#lib/server/storage/index.ts';
import { singleLineText } from '#lib/server/text-input.ts';
import type { Actions, PageServerLoad } from './$types';

type AcceptFailure = { failed: true; moved?: true; nameRequired?: true; nameControl?: true };

export const load: PageServerLoad = async ({ params, locals }) => {
	const requester = locals.requester;
	if (!requester) redirect(303, localizePath('/request', locals.locale));

	const db = getDb();
	const config = getConfig();

	const [template] = await db
		.select({ id: ndaTemplate.id, slug: ndaTemplate.slug })
		.from(ndaTemplate)
		.where(eq(ndaTemplate.id, params.templateId))
		.limit(1);

	// An unknown id and an agreement this person does not owe look the same.
	if (!template || !(await agreementOwed(db, requester.id, template.id))) {
		redirect(303, localizePath('/access/agreements', locals.locale));
	}

	const names = await db
		.select({ locale: ndaTemplateTranslation.locale, name: ndaTemplateTranslation.name })
		.from(ndaTemplateTranslation)
		.where(eq(ndaTemplateTranslation.templateId, template.id));
	const name = names.find((row) => row.locale === locals.locale) ?? names[0];

	const effective = await effectiveVersion(db, template.id, config.locales);
	const body = effective?.bodies[locals.locale];

	// No fallback locale: nobody is shown a contract in a language they did not choose.
	if (!effective || !body) {
		return { slug: template.slug, name: name?.name ?? template.slug, agreement: null };
	}

	return {
		slug: template.slug,
		name: name?.name ?? template.slug,
		agreement: {
			versionId: effective.versionId,
			sha256: body.sha256,
			root: parseAgreementBody(body.bodyMd)
		}
	};
};

export const actions: Actions = {
	default: async (event) => {
		const requester = event.locals.requester;
		if (!requester) redirect(303, localizePath('/request', event.locals.locale));

		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		const limited = await consumeRateLimit(db, {
			key: rateLimitKey('accept:ip', limiterAddress(ip)),
			limit: 20,
			windowSeconds: 3600
		});
		if (!limited.allowed) return fail<AcceptFailure>(429, { failed: true });

		if (!(await agreementOwed(db, requester.id, event.params.templateId))) {
			return fail<AcceptFailure>(403, { failed: true });
		}

		const form = await event.request.formData();
		const typedName = String(form.get('typedName') ?? '').trim();
		const versionId = String(form.get('versionId') ?? '');
		const sha256 = String(form.get('sha256') ?? '');

		if (!typedName) return fail<AcceptFailure>(400, { failed: true, nameRequired: true });
		if (!singleLineText().safeParse(typedName).success) {
			return fail<AcceptFailure>(400, { failed: true, nameControl: true });
		}

		let acceptanceId: string;
		let created: boolean;
		let effective: EffectiveVersion;
		try {
			({ acceptanceId, created, effective } = await recordAcceptance(db, {
				requesterId: requester.id,
				versionId,
				typedName,
				sha256,
				ip,
				ua: event.request.headers.get('user-agent'),
				locales: config.locales
			}));
		} catch (cause) {
			if (cause instanceof VersionMoved) {
				return fail<AcceptFailure>(409, { failed: true, moved: true });
			}
			throw cause;
		}

		// Not in a job, which would leave an acceptance without its record for a while. Only when
		// created: a second render would orphan the first object and restamp its date.
		if (created) {
			// The version `recordAcceptance` resolved in its transaction; a second lookup could differ.
			const body = effective.bodies[event.locals.locale];

			if (body) {
				const [name] = await db
					.select({ name: ndaTemplateTranslation.name })
					.from(ndaTemplateTranslation)
					.where(
						and(
							eq(ndaTemplateTranslation.templateId, event.params.templateId),
							eq(ndaTemplateTranslation.locale, event.locals.locale)
						)
					)
					.limit(1);

				const agreement = name?.name ?? event.params.templateId;
				const storageKey = await storeRecord(
					db,
					getStorage(),
					acceptanceId,
					await renderRecord({
						fontDir: config.ndaFontDir,
						title: agreement,
						version: effective.version,
						bodyMd: body.bodyMd,
						typedName,
						email: requester.email,
						company: requester.company,
						acceptedAt: new Date(),
						ip,
						sha256: body.sha256,
						locale: event.locals.locale
					})
				);

				const attachments = [
					{ filename: 'acceptance.pdf', contentType: 'application/pdf', storageKey }
				];

				const copies = [{ to: requester.email, locale: event.locals.locale }];
				if (config.mail.staffNotificationEmail) {
					copies.push({
						to: config.mail.staffNotificationEmail,
						locale: config.defaultLocale
					});
				}

				for (const copy of copies) {
					await enqueueEmail(db, {
						...copy,
						template: 'nda_record',
						payload: { agreement, attachments }
					});
				}
			}
		}

		await activateGrants(db, requester.id, {
			scope: await acceptanceScope(db),
			locales: config.locales
		});

		// The typed name and address are personal data and stay out of `meta`.
		await recordEvent(db, {
			action: 'nda_acceptance.recorded',
			actor: { type: 'requester', id: requester.id },
			subjectType: 'nda_acceptance',
			subjectId: acceptanceId,
			ip: ip ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined,
			meta: { templateId: event.params.templateId, versionId }
		});

		redirect(303, localizePath('/access/agreements', event.locals.locale));
	}
};
