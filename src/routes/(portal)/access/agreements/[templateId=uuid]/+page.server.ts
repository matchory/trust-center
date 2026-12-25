import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { parseAgreementBody } from '#lib/markdown/subset.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { agreementOwed } from '#lib/server/access/agreements.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaTemplate } from '#lib/server/db/schema/index.ts';
import { clientIp, limiterAddress, requestOrigin } from '#lib/server/http/client-ip.ts';
import { acceptAgreement, VersionNotOfAgreement } from '#lib/server/nda/accept.ts';
import { RequesterErased, VersionMoved } from '#lib/server/nda/acceptance.ts';
import { agreementTitles } from '#lib/server/nda/names.ts';
import { effectiveVersion } from '#lib/server/nda/templates.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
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
	if (!template || !(await agreementOwed(db, requester.id, template.id, config))) {
		redirect(303, localizePath('/access/agreements', locals.locale));
	}

	const name = (await agreementTitles(db, [template.id], locals.locale)).get(template.id)!;

	const effective = await effectiveVersion(db, template.id, config.locales);
	const body = effective?.bodies[locals.locale];

	// No fallback locale: nobody is shown a contract in a language they did not choose.
	if (!effective || !body) {
		return { slug: template.slug, name, agreement: null };
	}

	return {
		slug: template.slug,
		name,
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
		const ip = clientIp(event);

		const limited = await consumeRateLimit(db, {
			key: rateLimitKey('accept:ip', limiterAddress(ip)),
			limit: 20,
			windowSeconds: 3600
		});
		if (!limited.allowed) return fail<AcceptFailure>(429, { failed: true });

		if (!(await agreementOwed(db, requester.id, event.params.templateId, getConfig()))) {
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

		try {
			await acceptAgreement(db, {
				requesterId: requester.id,
				templateId: event.params.templateId,
				versionId,
				typedName,
				sha256,
				locale: event.locals.locale,
				origin: requestOrigin(event)
			});
		} catch (cause) {
			if (cause instanceof VersionMoved) {
				return fail<AcceptFailure>(409, { failed: true, moved: true });
			}
			if (cause instanceof VersionNotOfAgreement || cause instanceof RequesterErased) {
				return fail<AcceptFailure>(403, { failed: true });
			}
			throw cause;
		}

		redirect(303, localizePath('/access/agreements', event.locals.locale));
	}
};
