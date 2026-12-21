import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import {
	getAnswerForAdmin,
	listAnswerOwners,
	type AdminAnswer
} from '#lib/server/content/answers.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { listControlsForAdmin } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	addAnswerVariantOp,
	deleteAnswerOp,
	deleteAnswerVariantOp,
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerFrameworkRefsOp,
	setAnswerReferencesOp,
	setAnswerTranslations,
	updateAnswerOp
} from '#lib/server/ops/content/answers.ts';
import {
	ANSWER_REFERENCES_MAX,
	FRAMEWORK_REFS_MAX,
	VARIANT_QUESTION_MAX,
	VARIANTS_MAX
} from '#lib/server/ops/content/shared.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getAnswerForAdmin(db, params.id, locals.locale);
	if (!item) error(404, 'Answer not found');
	const [categories, controls, documents, certifications, owners, events] = await Promise.all([
		listAnswerCategories(db),
		listControlsForAdmin(db),
		listDocumentsForAdmin(db),
		listCertificationsForAdmin(db),
		listAnswerOwners(db, item.ownerStaffId),
		queryEvents(db, { subjectType: 'answer', subjectId: params.id, limit: 5 })
	]);
	const { baseUrl, defaultLocale } = getConfig();
	const name = (names: Record<string, string>, slug: string) =>
		nameOf(names, locals.locale, defaultLocale) ?? slug;
	// An answer has no page of its own: its address is its question on the FAQ
	// page, which opens it (`#question-<slug>`).
	const portalPath = `${localizePath('/faq', locals.locale)}#question-${item.slug}`;
	return {
		answer: item,
		categories,
		owners,
		variantQuestionMax: VARIANT_QUESTION_MAX,
		variantsMax: VARIANTS_MAX,
		referencesMax: ANSWER_REFERENCES_MAX,
		frameworkRefsMax: FRAMEWORK_REFS_MAX,
		// What an answer may cite, named as the reader reads each; a
		// certification's name is its framework.
		referenceChoices: [
			...controls.map((row) => ({
				kind: 'control' as const,
				id: row.id,
				title: name(row.titles, row.slug)
			})),
			...documents.map((row) => ({
				kind: 'document' as const,
				id: row.id,
				title: name(row.titles, row.slug)
			})),
			...certifications.map((row) => ({
				kind: 'certification' as const,
				id: row.id,
				title: row.framework || row.slug
			}))
		],
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		portalPath,
		address: new URL(portalPath, baseUrl).href,
		breadcrumb: name(namesFrom(item.translations, 'question'), item.slug)
	};
};

/**
 * The cited set, from exactly one source. Without JavaScript the picker's
 * `<noscript>` select carries the choice and its marker says so; with it, or
 * before it has started, the hidden inputs carry the set on screen. The hidden
 * inputs are in the server's HTML either way, so reading both would keep a
 * citation the person removed.
 */
const referencesFrom = (form: FormData) =>
	(form.has('_reference_noscript')
		? form.getAll('reference_noscript')
		: form.getAll('reference')
	).map((value) => {
		const [kind, ...id] = String(value).split(':');
		// The operation parses the kind, and the id as a uuid.
		return { kind: kind ?? '', targetId: id.join(':') };
	});

/** Paired by position; a row left blank is no mapping. */
function frameworkRefsFrom(form: FormData) {
	const frameworks = form.getAll('framework');
	return form
		.getAll('ref')
		.map((ref, index) => ({ framework: String(frameworks[index] ?? ''), ref: String(ref).trim() }))
		.filter((item) => item.ref !== '');
}

/**
 * The phrasings the form removes and the new ones it adds, paired by
 * position. A removal is only one the page named (`variant_remove`), and only
 * of a phrasing that is still there: one added after the page loaded, by an
 * agent's outcome, say, is not on the page and stays.
 */
function variantsFrom(form: FormData, saved: AdminAnswer['variants']) {
	const named = new Set(form.getAll('variant_remove').map(String));
	const locales = form.getAll('variantLocale');
	return {
		removed: saved.filter((variant) => named.has(variant.id)).map((variant) => variant.id),
		added: form
			.getAll('variantQuestion')
			.map((question, index) => ({
				locale: String(locales[index] ?? ''),
				question: String(question).trim()
			}))
			.filter((item) => item.question !== '')
	};
}

const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

/** The inputs `answers.update` owns. */
const META_FIELDS = ['slug', 'categoryId', 'tier', 'ownerStaffId', 'reviewIntervalDays'];
const TEXT_FIELDS = ['question', 'answer'];
const VARIANT_FIELDS = ['variant_remove', 'variantLocale', 'variantQuestion'];

const sameSet = (a: string[], b: string[]) =>
	a.length === b.length && a.every((item) => b.includes(item));

/**
 * A refusal the default mapping would put on a field the page does not show
 * where it happened: a translation's is its language's, and a phrasing's own
 * (`question`, `locale`, from `answers.add_variant`) is the add row's.
 */
function saveFailure(cause: OpError) {
	const translation = translationFailure(cause);
	if (translation) return translation;
	if (cause.code === 'invalid' && (cause.field === 'question' || cause.field === 'locale')) {
		return fail<AdminActionFailure>(400, { field: 'variantQuestion' });
	}
}

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings,
	// the texts, the citations, the framework mappings and the phrasings, in one
	// transaction. A step runs when the save bar says its inputs changed (all of
	// them without JavaScript, which sends no `_changed`) and what the form
	// holds differs from what is stored: a save without JavaScript then writes
	// no event about a part nobody touched.
	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = form.getAll('_changed').map(String);
			const all = changed.length === 0;
			const touched = (fields: string[]) =>
				all || changed.some((name) => fields.includes(name.split('.')[0]!));
			// The answer as stored: the flag is the rail's business and is written
			// back as it is. A publish landing between this read and the write
			// moves the version, so the operation refuses the save as stale.
			const current = await getAnswerForAdmin(getDb(), id);
			if (!current) error(404, 'Answer not found');
			const steps: SaveStep[] = [];
			// A first step moves the version, so a later one expects the new one.
			const version = (previous: unknown) =>
				(previous as { updatedAt: string } | null)?.updatedAt ?? form.get('expectedUpdatedAt');

			const interval = String(form.get('reviewIntervalDays') ?? '').trim();
			const meta = {
				slug: form.get('slug'),
				categoryId: form.get('categoryId'),
				tier: form.get('tier'),
				// An empty field is none: the owner-less, default-interval state.
				ownerStaffId: orNull(form.get('ownerStaffId')),
				reviewIntervalDays: interval === '' ? null : Number(interval)
			};
			const metaDiffers =
				meta.slug !== current.slug ||
				meta.categoryId !== current.categoryId ||
				meta.tier !== current.tier ||
				meta.ownerStaffId !== current.ownerStaffId ||
				meta.reviewIntervalDays !== current.reviewIntervalDays;
			if (touched(META_FIELDS) && metaDiffers) {
				steps.push({
					op: updateAnswerOp,
					input: (previous) => ({
						id,
						expectedUpdatedAt: version(previous),
						...meta,
						published: current.published
					})
				});
			}

			const translations = translationsFromForm(form, getConfig().locales, TEXT_FIELDS);
			const stored = new Map(current.translations.map((item) => [item.locale, item]));
			const textsDiffer = Object.entries(translations).some(([locale, fields]) =>
				TEXT_FIELDS.some(
					(field) =>
						(fields[field] ?? '') !== (stored.get(locale)?.[field as 'question' | 'answer'] ?? '')
				)
			);
			if (touched(TEXT_FIELDS) && textsDiffer) {
				steps.push({
					op: setAnswerTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: version(previous),
						translations
					})
				});
			}

			const references = referencesFrom(form);
			if (
				touched(['reference']) &&
				!sameSet(
					references.map((item) => `${item.kind}:${item.targetId}`),
					current.references.map((item) => `${item.kind}:${item.targetId}`)
				)
			) {
				steps.push({
					op: setAnswerReferencesOp,
					input: (previous) => ({ id, expectedUpdatedAt: version(previous), references })
				});
			}

			const refs = frameworkRefsFrom(form);
			if (
				touched(['framework', 'ref']) &&
				!sameSet(
					refs.map((item) => `${item.framework}:${item.ref.toUpperCase()}`),
					current.frameworkRefs.map((item) => `${item.framework}:${item.ref}`)
				)
			) {
				steps.push({
					op: setAnswerFrameworkRefsOp,
					input: (previous) => ({ id, expectedUpdatedAt: version(previous), refs })
				});
			}

			// No version check for phrasings, by choice: an agent's recorded outcome
			// adds one, and a version that moved for that would turn every open
			// editor's save stale. The save deletes only what the page named and
			// adds only what it typed, so what arrived meanwhile is kept, and a
			// phrasing added twice is refused as a duplicate.
			if (touched(VARIANT_FIELDS)) {
				const variants = variantsFrom(form, current.variants);
				// Removed first, so a phrasing removed and added again in one save
				// is not refused as a duplicate of itself.
				for (const variantId of variants.removed) {
					steps.push({ op: deleteAnswerVariantOp, input: () => ({ id, variantId }) });
				}
				for (const item of variants.added) {
					steps.push({ op: addAnswerVariantOp, input: () => ({ id, ...item }) });
				}
			}
			return steps;
		},
		onFailure: saveFailure,
		fallbackField: 'question'
	}),

	// The rail's publish or withdraw: the flag alone, every other field as the
	// row holds it now. The version is the page's, so a publish over a change
	// the page has not shown is refused as stale rather than put live unseen.
	setPublished: formAction(updateAnswerOp, {
		read: async (form, event) => {
			const current = await getAnswerForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Answer not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				categoryId: current.categoryId,
				published: form.get('published') === 'true',
				tier: current.tier,
				ownerStaffId: current.ownerStaffId,
				reviewIntervalDays: current.reviewIntervalDays
			};
		},
		fallbackField: 'published'
	}),

	// A person's own judgement (`scope: null`), never part of the save: each is
	// a claim made in their name about the text as saved, with its own
	// confirmation in the rail. The version is the page's, so a claim about a
	// text that changed since it loaded is refused as stale.
	markReviewed: formAction(markAnswerReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'reviewed'
	}),

	setAutoSend: formAction(setAnswerAutoSend, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			approved: form.get('approved') === 'true'
		}),
		fallbackField: 'approved'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the answer, records nothing.
	remove: formAction(deleteAnswerOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		fallbackField: 'slug'
	})
};
