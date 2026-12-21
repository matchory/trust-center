import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { parseAgreementBody } from '#lib/markdown/subset.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { agreementOwed } from '#lib/server/access/grants.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaTemplate, ndaTemplateTranslation } from '#lib/server/db/schema/index.ts';
import { clientIp, limiterAddress, requestOrigin } from '#lib/server/http/client-ip.ts';
import { acceptAgreement, VersionNotOfAgreement } from '#lib/server/nda/accept.ts';
import { VersionMoved } from '#lib/server/nda/acceptance.ts';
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

	// Not a 404 with a reason: which agreements exist is not this reader's
	// business, and an id that names nothing looks the same as one they were
	// never asked for — which is also what one they were never asked for gets.
	if (!template || !(await agreementOwed(db, requester.id, template.id))) {
		redirect(303, localizePath('/access/agreements', locals.locale));
	}

	// The reader's language first. Any one row stood here, so an English
	// reader could be shown the German title above an English text.
	const names = await db
		.select({ locale: ndaTemplateTranslation.locale, name: ndaTemplateTranslation.name })
		.from(ndaTemplateTranslation)
		.where(eq(ndaTemplateTranslation.templateId, template.id));
	const name = names.find((row) => row.locale === locals.locale) ?? names[0];

	const effective = await effectiveVersion(db, template.id, config.locales);
	const body = effective?.bodies[locals.locale];

	// §5.2: the page refuses to render rather than falling back to another
	// locale. Presenting somebody a contract in a language they did not choose
	// is worse than telling them the page is unavailable.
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
		const ip = clientIp(event);

		// A missing client address falls back to a shared bucket rather than
		// skipping the check — the same choice every other requester-facing
		// endpoint makes.
		const limited = await consumeRateLimit(db, {
			key: rateLimitKey('accept:ip', limiterAddress(ip)),
			limit: 20,
			windowSeconds: 3600
		});
		if (!limited.allowed) return fail<AcceptFailure>(429, { failed: true });

		// Only an agreement a grant or an open request of theirs asks for (red-team F-02).
		if (!(await agreementOwed(db, requester.id, event.params.templateId))) {
			return fail<AcceptFailure>(403, { failed: true });
		}

		const form = await event.request.formData();
		const typedName = String(form.get('typedName') ?? '').trim();
		const versionId = String(form.get('versionId') ?? '');
		const sha256 = String(form.get('sha256') ?? '');

		// A signature needs a name on it. Refused here rather than by a database
		// constraint, so the reader is told which field to fix.
		if (!typedName) return fail<AcceptFailure>(400, { failed: true, nameRequired: true });
		// The name is printed on the record and listed in the company access
		// report; a line break or a NUL is nothing a person signs with.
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
			// The version moved while they were reading. Re-rendering is the whole
			// remedy: they read the current text and accept that instead.
			if (cause instanceof VersionMoved) {
				return fail<AcceptFailure>(409, { failed: true, moved: true });
			}
			// A version of an agreement other than the one they owe, which this
			// page is about.
			if (cause instanceof VersionNotOfAgreement) return fail<AcceptFailure>(403, { failed: true });
			throw cause;
		}

		redirect(303, localizePath('/access/agreements', event.locals.locale));
	}
};
