import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { SHOWN_CONTROL_STATUSES } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getControlForAdmin, listControlGroups } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	saveAction,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteControlOp,
	setControlTranslations,
	updateControlOp
} from '#lib/server/ops/content/controls.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getControlForAdmin(db, params.id);
	if (!item) error(404, 'Control not found');

	const [groups, documents, events] = await Promise.all([
		listControlGroups(db),
		listDocumentsForAdmin(db),
		queryEvents(db, { subjectType: 'control', subjectId: params.id, limit: 5 })
	]);
	// A control has no page of its own: its address is its row on the controls
	// page. The link is offered only where a visitor can find that row, which is
	// a published control in a shown status (`shownControl()`).
	const portalPath = `${localizePath('/controls', locals.locale)}#control-${item.slug}`;
	const shown =
		item.published && (SHOWN_CONTROL_STATUSES as readonly string[]).includes(item.status);
	return {
		control: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'title'), locals.locale, getConfig().defaultLocale) ??
			item.slug,
		groups,
		documents,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		portalHref: shown ? portalPath : null,
		address: new URL(portalPath, getConfig().baseUrl).href
	};
};

/**
 * The linked documents, from exactly one source. Without JavaScript the
 * picker's `<noscript>` select carries the choice and its marker says so; with
 * it, or before it has started, the hidden inputs carry the set on screen. The
 * hidden inputs are in the server's HTML either way, so reading both would
 * keep a document the person deselected.
 */
const evidenceFrom = (form: FormData) =>
	(form.has('_evidence_noscript') ? form.getAll('evidence_noscript') : form.getAll('evidence')).map(
		String
	);

/** The inputs `controls.update` owns; any other changed name is a translation. */
const META_FIELDS = ['slug', 'groupId', 'status', 'evidence'];

/**
 * A text past the operation's bound is refused on
 * `translations.<locale>.<field>`, which the default mapping answers as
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
// transaction and audit event are the ones an agent's MCP call runs. The
// audit meta, including `evidenceIds` rather than the form's `evidence`, is
// the operation's, which kept the console's shape.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings and
	// the translations, each only if the save bar says it changed, in one
	// transaction. Without JavaScript the bar sends no `_changed` and nothing can
	// tell what changed, so both run.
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
				const current = await getControlForAdmin(getDb(), id);
				steps.push({
					op: updateControlOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						groupId: form.get('groupId'),
						status: form.get('status'),
						published: current?.published ?? false,
						// The complete set every time, so an empty selection clears it.
						evidence: evidenceFrom(form)
					})
				});
			}

			if (all || changed.some((name) => !META_FIELDS.includes(name))) {
				steps.push({
					op: setControlTranslations,
					// A first step moved the version, so this one expects the new one.
					input: (previous) => ({
						id,
						expectedUpdatedAt:
							(previous as { updatedAt: string } | null)?.updatedAt ??
							form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['title', 'description'])
					})
				});
			}
			return steps;
		},
		onFailure: tooLong,
		fallbackField: 'title'
	}),

	// The rail's publish or withdraw: the flag alone, every other field as the
	// row holds it now. The version is the page's, so a publish over a change
	// the page has not shown is refused as stale rather than put live unseen.
	setPublished: formAction(updateControlOp, {
		read: async (form, event) => {
			const current = await getControlForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Control not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				groupId: current.groupId,
				status: current.status,
				published: form.get('published') === 'true',
				evidence: current.evidenceDocumentIds
			};
		},
		fallbackField: 'published'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the control, records nothing.
	remove: formAction(deleteControlOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/controls', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/controls', event.locals.locale)),
		fallbackField: 'slug'
	})
};
