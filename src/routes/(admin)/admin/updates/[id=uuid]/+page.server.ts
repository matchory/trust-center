import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { fromUtcInput, updateShownIn, utcInputValue } from '#lib/admin/updates.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorOptions } from '#lib/server/content/subprocessors.ts';
import { getUpdateForAdmin } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteUpdateOp,
	setUpdateTranslations,
	updateUpdateOp
} from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	// Neither read feeds the other, so they go together rather than one after
	// the other.
	const [item, subprocessors, events] = await Promise.all([
		getUpdateForAdmin(db, params.id),
		listSubprocessorOptions(db),
		queryEvents(db, { subjectType: 'update_post', subjectId: params.id, limit: 5 })
	]);
	if (!item) error(404, 'Update not found');

	const { baseUrl, locales, defaultLocale, mail } = getConfig();
	// An update has no page of its own: it is an article of the updates page,
	// whose id is its slug. The link is offered only while it is live and the
	// reader of this console's language finds it there (`updateShownIn`).
	const portalPath = `${localizePath('/updates', locals.locale)}#update-${item.slug}`;
	const shownIn = updateShownIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	// One clock for the page: the state, its sentence and the save label are
	// all read against it, on the server and again after hydration.
	const now = new Date();
	const live = item.publishedAt !== null && item.publishedAt <= now;
	return {
		post: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'title'), locals.locale, defaultLocale) ?? item.slug,
		subprocessors,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		now,
		// Without a mail server nobody is mailed, so the rail does not say anyone may be.
		mailOn: Boolean(mail.smtpUrl),
		portalHref: live && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

/** The inputs `updates.update` owns; the rest are the texts. */
const isMeta = (name: string) =>
	['slug', 'kind', 'publishedAt', 'subprocessor', 'subprocessor_noscript'].includes(name) ||
	name.startsWith('direction.');

/**
 * The subprocessors the form names, each with its direction. Without
 * JavaScript the `<noscript>` select carries the set and its marker says so;
 * one named there for the first time has no direction yet and starts as an
 * addition, which the person can turn into a removal once the page is back.
 */
function announcedFrom(form: FormData) {
	const ids = form.has('_subprocessor_noscript')
		? form.getAll('subprocessor_noscript')
		: form.getAll('subprocessor');
	return ids
		.map(String)
		.filter(Boolean)
		.map((id) => ({ id, direction: form.get(`direction.${id}`) ?? 'added' }));
}

/**
 * The date as typed, read as the UTC the field shows. A field left as the page
 * showed it keeps the stored instant: the input holds minutes, and a post put
 * out by "Publish now" has seconds, which an untouched save must not cut off.
 */
function publishedAtFrom(form: FormData, stored: Date | null): string | null {
	const raw = String(form.get('publishedAt') ?? '');
	const typed = fromUtcInput(raw);
	if (stored && typed && raw.trim().slice(0, 16) === utcInputValue(stored)) {
		return stored.toISOString();
	}
	return typed;
}

/** A version carried from the step before, or the page's when this is the first. */
const versionAfter = (previous: unknown, form: FormData) =>
	(previous as { updatedAt: string } | null)?.updatedAt ?? form.get('expectedUpdatedAt');

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings
	// and the texts, each only if the save bar says it changed, in one
	// transaction. Without JavaScript the bar sends no `_changed` and nothing can
	// tell what changed, so both run.
	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = form.getAll('_changed').map(String);
			const all = changed.length === 0;
			const steps: SaveStep[] = [];

			if (all || changed.some(isMeta)) {
				const current = await getUpdateForAdmin(getDb(), id);
				steps.push({
					op: updateUpdateOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						kind: form.get('kind'),
						publishedAt: publishedAtFrom(form, current?.publishedAt ?? null),
						subprocessors: announcedFrom(form)
					})
				});
			}

			if (all || changed.some((name) => !isMeta(name))) {
				steps.push({
					op: setUpdateTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['title', 'body'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'slug'
	}),

	// The rail's publish or withdraw: the date alone, every other field as the
	// row holds it now. Publishing puts it out now; withdrawing, or taking back a
	// scheduled one, makes it a draft again. The version is the page's, so a
	// publish over a change the page has not shown is refused as stale.
	setPublished: formAction(updateUpdateOp, {
		read: async (form, event) => {
			const current = await getUpdateForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Update not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				kind: current.kind,
				publishedAt: form.get('published') === 'true' ? new Date().toISOString() : null,
				subprocessors: current.subprocessors
			};
		},
		fallbackField: 'publishedAt'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the update, records nothing.
	remove: formAction(deleteUpdateOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/updates', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/updates', event.locals.locale)),
		fallbackField: 'slug'
	})
};
