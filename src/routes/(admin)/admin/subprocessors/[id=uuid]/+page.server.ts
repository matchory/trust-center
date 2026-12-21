import { error, redirect } from '@sveltejs/kit';
import { subprocessorShownIn } from '#lib/admin/subprocessors.ts';
import { countryOptionsWith } from '#lib/countries.ts';
import { utcDay } from '#lib/format.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getSubprocessorForAdmin } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { consoleDomain, logoStep } from '#lib/server/admin/subprocessor-form.ts';
import {
	formAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteSubprocessorOp,
	setSubprocessorTranslations,
	updateSubprocessorOp
} from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getSubprocessorForAdmin(db, params.id);
	if (!item) error(404, 'Subprocessor not found');

	const events = await queryEvents(db, {
		subjectType: 'subprocessor',
		subjectId: params.id,
		limit: 5
	});
	const { baseUrl, locales, defaultLocale } = getConfig();
	// A subprocessor has no page of its own: it is a row of the portal's list,
	// whose id is its slug. The link is offered only where the reader of this
	// console's language finds that row (`subprocessorShownIn`).
	const portalPath = `${localizePath('/subprocessors', locals.locale)}#subprocessor-${item.slug}`;
	const shownIn = subprocessorShownIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		subprocessor: item,
		breadcrumb: item.name,
		// Named here, in the console's language, so the server's list and the
		// hydrated one agree on every name.
		countries: countryOptionsWith(item.country, locals.locale),
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

/** An empty input is "none": no hosting provider, no DPA link, no date. */
const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

/** The inputs `subprocessors.update` owns. */
const META_FIELDS = [
	'slug',
	'name',
	'legalEntity',
	'country',
	'region',
	'domain',
	'hostingProvider',
	'dpaUrl',
	'startedAt',
	'endedAt'
];
/** The input `subprocessors.set_logo` owns, as the save bar sees it. */
const LOGO_FIELD = 'logoChange';

/** A version carried from the step before, or the page's when this is the first. */
const versionAfter = (previous: unknown, form: FormData) =>
	(previous as { updatedAt: string } | null)?.updatedAt ?? form.get('expectedUpdatedAt');

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings,
	// the texts and the logo, each only if the save bar says it changed, in one
	// transaction. Without JavaScript the bar sends no `_changed` and nothing can
	// tell what changed, so the settings and the texts run, and the logo when a
	// file came or its removal was pressed.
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
				const current = await getSubprocessorForAdmin(getDb(), id);
				steps.push({
					op: updateSubprocessorOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						name: form.get('name'),
						legalEntity: form.get('legalEntity'),
						country: form.get('country'),
						region: form.get('region'),
						domain: consoleDomain(form.get('domain')),
						published: current?.published ?? false,
						hostingProvider: orNull(form.get('hostingProvider')),
						dpaUrl: orNull(form.get('dpaUrl')),
						startedAt: orNull(form.get('startedAt')),
						endedAt: orNull(form.get('endedAt'))
					})
				});
			}

			if (all || changed.some((name) => !META_FIELDS.includes(name) && name !== LOGO_FIELD)) {
				steps.push({
					op: setSubprocessorTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, [
							'purpose',
							'dataCategories'
						])
					})
				});
			}

			if (all || changed.includes(LOGO_FIELD)) {
				const logo = await logoStep(form, id, (previous) => versionAfter(previous, form));
				if (logo) steps.push(logo);
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	// The rail's publish or withdraw: the flag alone, every other field as the
	// row holds it now. The version is the page's, so a publish over a change
	// the page has not shown is refused as stale rather than put live unseen.
	setPublished: formAction(updateSubprocessorOp, {
		read: async (form, event) => {
			const current = await getSubprocessorForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Subprocessor not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				name: current.name,
				legalEntity: current.legalEntity,
				country: current.country,
				region: current.region,
				domain: current.domain,
				published: form.get('published') === 'true',
				hostingProvider: current.hostingProvider,
				dpaUrl: current.dpaUrl,
				startedAt: utcDay(current.startedAt),
				endedAt: utcDay(current.endedAt)
			};
		},
		fallbackField: 'published'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the subprocessor, records nothing.
	remove: formAction(deleteSubprocessorOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/subprocessors', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/subprocessors', event.locals.locale)),
		fallbackField: 'slug'
	})
};
