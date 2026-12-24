import { error } from '@sveltejs/kit';
import { countryOptionsWith } from '#lib/countries.ts';
import { utcDay } from '#lib/format.ts';
import { localizePath, readableIn } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getSubprocessorForAdmin } from '#lib/server/content/subprocessors.ts';
import { listOwners } from '#lib/server/content/owners.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { consoleDomain, logoStep } from '#lib/server/admin/subprocessor-form.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	textOrNull,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep,
	numberOrNull
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteSubprocessorOp,
	markSubprocessorReviewed,
	deleteSubprocessorTranslationOp,
	setSubprocessorTranslations,
	updateSubprocessorOp
} from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [item, history] = await Promise.all([
		getSubprocessorForAdmin(db, params.id),
		subjectHistory(db, 'subprocessor', params.id)
	]);
	if (!item) error(404, 'Subprocessor not found');
	const owners = await listOwners(db, item.ownerStaffId, { contributors: false });

	const { baseUrl, locales, defaultLocale } = getConfig();
	const portalPath = `${localizePath('/subprocessors', locals.locale)}#subprocessor-${item.slug}`;
	const shownIn = readableIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		subprocessor: item,
		breadcrumb: item.name,
		// Named on the server: the browser's names can differ and break hydration.
		countries: countryOptionsWith(item.country, locals.locale),
		owners,
		history,
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

const isMeta = (name: string) =>
	[
		'slug',
		'name',
		'legalEntity',
		'country',
		'region',
		'domain',
		'hostingProvider',
		'dpaUrl',
		'startedAt',
		'endedAt',
		'ownerStaffId',
		'reviewIntervalDays'
	].includes(name);
const isLogo = (name: string) => name === 'logoChange';

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteSubprocessorTranslationOp),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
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
						hostingProvider: textOrNull(form.get('hostingProvider')),
						dpaUrl: textOrNull(form.get('dpaUrl')),
						startedAt: textOrNull(form.get('startedAt')),
						endedAt: textOrNull(form.get('endedAt')),
						ownerStaffId: textOrNull(form.get('ownerStaffId')),
						reviewIntervalDays: numberOrNull(form.get('reviewIntervalDays'))
					})
				});
			}

			if (changed((name) => !isMeta(name) && !isLogo(name))) {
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

			if (changed(isLogo)) {
				const logo = await logoStep(form, id);
				if (logo) steps.push(logo);
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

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
				endedAt: utcDay(current.endedAt),
				ownerStaffId: current.ownerStaffId,
				reviewIntervalDays: current.reviewIntervalDays
			};
		},
		fallbackField: 'published'
	}),

	markReviewed: formAction(markSubprocessorReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'reviewed'
	}),

	remove: formAction(deleteSubprocessorOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/subprocessors'),
		fallbackField: 'slug'
	})
};
