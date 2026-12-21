import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { postureShownIn } from '#lib/admin/posture.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getPostureForAdmin, listPostureForAdmin } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deletePostureOp,
	setPostureTranslations,
	updatePostureOp
} from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [statements, documents, events] = await Promise.all([
		listPostureForAdmin(db),
		listDocumentsForAdmin(db),
		queryEvents(db, { subjectType: 'posture_statement', subjectId: params.id, limit: 5 })
	]);
	const item = statements.find((row) => row.id === params.id);
	if (!item) error(404, 'Statement not found');

	const { baseUrl, locales, defaultLocale } = getConfig();
	// A statement has no page of its own: it is a row of the home page's
	// panel. The link is offered only where the reader of this console's
	// language finds that row (`postureShownIn`).
	const portalPath = `${localizePath('/', locals.locale)}#posture-${item.slug}`;
	const shownIn = postureShownIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		statement: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'label'), locals.locale, defaultLocale) ?? item.slug,
		documents,
		// The home page's places other statements hold: a publish past six is
		// refused, and the rail says so before the click.
		shownOthers: statements.filter((row) => row.published && row.id !== item.id).length,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

/** An empty select or input submits '', which is "not set", not an invalid value. */
const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

/** The inputs `posture.update` owns; any other changed name is a translation. */
const META_FIELDS = ['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl'];

/**
 * The link as the operation takes it. The operation refuses a link field the
 * kind does not name; the console blanks them, so a value left in a field
 * the kind hides (or, before the page's script runs, shows beside the
 * others) is not an error here.
 */
function linkFrom(form: FormData) {
	const kind = form.get('linkKind') ?? 'none';
	return {
		linkKind: kind,
		linkDocumentId: kind === 'document' ? orNull(form.get('linkDocumentId')) : null,
		linkSection: kind === 'section' ? orNull(form.get('linkSection')) : null,
		linkUrl: kind === 'url' ? orNull(form.get('linkUrl')) : null
	};
}

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings and
	// the texts, each only if the save bar says it changed, in one transaction.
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
				const current = await getPostureForAdmin(getDb(), id);
				steps.push({
					op: updatePostureOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						status: form.get('status') ?? 'none',
						...linkFrom(form),
						published: current?.published ?? false
					})
				});
			}

			if (all || changed.some((name) => !META_FIELDS.includes(name))) {
				steps.push({
					op: setPostureTranslations,
					// A first step moved the version, so this one expects the new one.
					input: (previous) => ({
						id,
						expectedUpdatedAt:
							(previous as { updatedAt: string } | null)?.updatedAt ??
							form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['label', 'statement'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'slug'
	}),

	// The rail's publish or withdraw: the flag alone, every other field as the
	// row holds it now. The version is the page's, so a publish over a change
	// the page has not shown is refused as stale rather than put live unseen.
	setPublished: formAction(updatePostureOp, {
		read: async (form, event) => {
			const current = await getPostureForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Statement not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				status: current.status,
				linkKind: current.linkKind,
				linkDocumentId: current.linkDocumentId,
				linkSection: current.linkSection,
				linkUrl: current.linkUrl,
				published: form.get('published') === 'true'
			};
		},
		fallbackField: 'published'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the statement, records nothing.
	remove: formAction(deletePostureOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/posture', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/posture', event.locals.locale)),
		fallbackField: 'slug'
	})
};
