import { error, fail, redirect } from '@sveltejs/kit';
import { certificationShownIn } from '#lib/admin/certifications.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getCertificationForAdmin } from '#lib/server/content/certifications.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	saveAction,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteCertificationOp,
	setCertificationTranslations,
	updateCertificationOp
} from '#lib/server/ops/content/certifications.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getCertificationForAdmin(db, params.id);
	if (!item) error(404, 'Certification not found');

	const [documents, events] = await Promise.all([
		listDocumentsForAdmin(db),
		queryEvents(db, { subjectType: 'certification', subjectId: params.id, limit: 5 })
	]);
	const { baseUrl, locales, defaultLocale } = getConfig();
	// A certification has no page of its own: it is a row of the home page's
	// panel. The link is offered only where the reader of this console's
	// language can find that row (`certificationShownIn`).
	const portalPath = `${localizePath('/', locals.locale)}#certification-${item.slug}`;
	const shownIn = certificationShownIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		certification: item,
		breadcrumb: item.framework,
		documents,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

/** An empty input is "none": no issuer, no date, no certificate document. */
const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

/** The inputs `certifications.update` owns; any other changed name is a scope. */
const META_FIELDS = [
	'slug',
	'framework',
	'issuer',
	'validFrom',
	'validUntil',
	'certificateDocumentId'
];

/**
 * A scope past the operation's bound is refused on
 * `translations.<locale>.scope`, which the default mapping answers as
 * `translations`, a field the page shows nowhere. Named here as the field and
 * the locale, so the refusal arrives under its own tab.
 */
function tooLong(cause: OpError) {
	if (cause.code !== 'invalid' || cause.reason !== 'too_long' || !cause.field) return;
	const [top, locale, field] = cause.field.split('.');
	if (top !== 'translations' || !locale || !field) return;
	return fail<AdminActionFailure>(400, { field, locale, message: 'too-long' });
}

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings and
	// the scopes, each only if the save bar says it changed, in one transaction.
	// Without JavaScript the bar sends no `_changed` and nothing can tell what
	// changed, so both run.
	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = form.getAll('_changed').map(String);
			const all = changed.length === 0;
			const steps: SaveStep[] = [];

			if (all || changed.some((name) => META_FIELDS.includes(name))) {
				// The flag is the rail's business, never the form's: read here and
				// written back as it is. A publish landing between this read and the
				// write moves the version, so the operation refuses the save as stale.
				const current = await getCertificationForAdmin(getDb(), id);
				steps.push({
					op: updateCertificationOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						framework: form.get('framework'),
						issuer: orNull(form.get('issuer')),
						published: current?.published ?? false,
						certificateDocumentId: orNull(form.get('certificateDocumentId')),
						validFrom: orNull(form.get('validFrom')),
						validUntil: orNull(form.get('validUntil'))
					})
				});
			}

			if (all || changed.some((name) => !META_FIELDS.includes(name))) {
				steps.push({
					op: setCertificationTranslations,
					// A first step moved the version, so this one expects the new one.
					input: (previous) => ({
						id,
						expectedUpdatedAt:
							(previous as { updatedAt: string } | null)?.updatedAt ??
							form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['scope'])
					})
				});
			}
			return steps;
		},
		onFailure: tooLong,
		fallbackField: 'framework'
	}),

	// The rail's publish or withdraw: the flag alone, every other field as the
	// row holds it now. The version is the page's, so a publish over a change
	// the page has not shown is refused as stale rather than put live unseen.
	setPublished: formAction(updateCertificationOp, {
		read: async (form, event) => {
			const current = await getCertificationForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Certification not found');
			const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				framework: current.framework,
				issuer: current.issuer,
				published: form.get('published') === 'true',
				certificateDocumentId: current.certificateDocumentId,
				validFrom: day(current.validFrom),
				validUntil: day(current.validUntil)
			};
		},
		fallbackField: 'published'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the certification, records nothing.
	remove: formAction(deleteCertificationOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/certifications', event.locals.locale)),
		onNotFound: (event) =>
			redirect(303, localizePath('/admin/certifications', event.locals.locale)),
		fallbackField: 'slug'
	})
};
