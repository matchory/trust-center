import { error } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { fromUtcInput, utcInputValue } from '#lib/admin/updates.ts';
import { localizePath, readableIn } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorOptions } from '#lib/server/content/subprocessors.ts';
import { getUpdateForAdmin } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteUpdateOp,
	deleteUpdateTranslationOp,
	setUpdateTranslations,
	updateUpdateOp
} from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [item, subprocessors, history] = await Promise.all([
		getUpdateForAdmin(db, params.id),
		listSubprocessorOptions(db),
		subjectHistory(db, 'update_post', params.id)
	]);
	if (!item) error(404, 'Update not found');

	const { baseUrl, locales, defaultLocale, mail } = getConfig();
	const portalPath = `${localizePath('/updates', locals.locale)}#update-${item.slug}`;
	const shownIn = readableIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	// One clock for the server and hydration.
	const now = new Date();
	const live = item.publishedAt !== null && item.publishedAt <= now;
	return {
		post: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'title'), locals.locale, defaultLocale) ?? item.slug,
		subprocessors,
		history,
		now,
		mailOn: Boolean(mail.smtpUrl),
		portalHref: live && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

const isMeta = (name: string) =>
	['slug', 'kind', 'publishedAt', 'subprocessor'].includes(name) || name.startsWith('direction.');

/** Without JavaScript, one not named before is posted as `id:direction`. */
function announcedFrom(form: FormData) {
	const posted = form.getAll(
		form.has('_subprocessor_noscript') ? 'subprocessor_noscript' : 'subprocessor'
	);
	return posted.map((value) => {
		const [id, direction] = String(value).split(':');
		return { id, direction: direction ?? form.get(`direction.${id}`) };
	});
}

/** The input holds minutes: an untouched field keeps the stored instant, seconds included. */
function publishedAtFrom(form: FormData, stored: Date | null): string | null {
	const raw = String(form.get('publishedAt') ?? '');
	const typed = fromUtcInput(raw);
	if (stored && typed && raw.trim().slice(0, 16) === utcInputValue(stored)) {
		return stored.toISOString();
	}
	return typed;
}

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteUpdateTranslationOp),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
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

			if (changed((name) => !isMeta(name))) {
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

	remove: formAction(deleteUpdateOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/updates'),
		fallbackField: 'slug'
	})
};
