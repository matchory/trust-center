import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '../sentences';
import { and, asc, eq, isNotNull, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { SubjectKind } from '../../../admin/audit-subject';
import { recordEvent } from '../../audit';
import { auditName } from '../../audit/naming';
import { getConfig } from '../../config';
import type { CategoryRow, CategoryStore } from '../../content/categories';
import type { Db } from '../../db';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import type { ReviewType } from '../review';
import {
	notRemovable,
	createSlug,
	expectedUpdatedAt,
	firstTextMode,
	movesPublished,
	newTexts,
	named,
	namesFromInput,
	namesOf,
	orderInput,
	pinOrder,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	requireOrder,
	reviewedChange,
	sameOrder,
	textWords,
	translationsInput,
	withIsoUpdatedAt,
	listed
} from './shared';
import { deleteTranslationOperation, removalSummary } from './translation-removal';

export interface CategoryKind {
	/** Permanent. */
	plural: string;
	/** Permanent. */
	type: SubjectKind;
	noun: string;
	nouns: string;
	sentences: {
		item: (inputs: { label: string }, options: { locale: Locale }) => string;
		reorder: (inputs: { list: string }, options: { locale: Locale }) => string;
	};
	short: string;
	store: CategoryStore;
	/** Checked under a lock, not left to the foreign key: two of the three cascade. */
	holds: { column: PgColumn; word: string };
	review: { type: ReviewType; published: SQL };
	description: boolean;
	requireDefaultName: boolean;
	/** The portal leaves out what it holds for readers who have no name for it. */
	hidesUnnamed: boolean;
}

export function categoryOperations(kind: CategoryKind) {
	const { store } = kind;
	const translated = {
		table: store.table,
		owner: store.key,
		required: ['name'],
		...(kind.description && { optional: ['description'] })
	};

	const shape = z.object({
		id: z.string(),
		slug: z.string(),
		position: z.number(),
		names: z.record(z.string(), z.string()),
		...(kind.description && { descriptions: z.record(z.string(), z.string().nullable()) }),
		updatedAt: z.string()
	});
	const toShape = (row: CategoryRow) => {
		const { translations, ...rest } = withIsoUpdatedAt(row);
		return kind.description
			? {
					...rest,
					descriptions: Object.fromEntries(translations.map((t) => [t.locale, t.description]))
				}
			: rest;
	};
	async function adminShape(db: Db, id: string) {
		const row = (await store.list(db)).find((category) => category.id === id);
		if (!row) throw new OpError('not_found');
		return toShape(row);
	}

	const audited = (ctx: OpContext, id: string) => ({
		actor: actorToAudit(ctx.actor),
		subjectType: kind.type,
		subjectId: id,
		ip: ctx.ip,
		ua: ctx.ua
	});

	const readNames = (translations: Record<string, Record<string, string>>) =>
		readTranslationInput(translations, translated);

	async function holdsPublished(db: Db, id: string): Promise<boolean> {
		const [held] = await db
			.select({ id: kind.holds.column })
			.from(kind.holds.column.table)
			.where(and(eq(kind.holds.column, id), kind.review.published))
			.limit(1);
		return !!held;
	}

	async function writeNames(db: Db, id: string, values: ReturnType<typeof readNames>) {
		const { defaultLocale } = getConfig();
		if (
			kind.requireDefaultName &&
			!values.has(defaultLocale) &&
			!(defaultLocale in (await namesOf(db, store.key, store.translations.name, id)))
		) {
			throw new OpError('invalid', {
				field: 'name',
				locale: defaultLocale,
				detail: 'a name in the default locale is required'
			});
		}
		for (const [locale, entry] of values) {
			await store.setTranslation(db, id, locale, {
				name: entry.name!,
				...(kind.description && { description: entry.description ?? null })
			});
		}
	}

	const skipped = kind.requireDefaultName
		? 'A name in the default locale is required unless one is stored; a locale with an empty name is skipped'
		: 'A locale with an empty name is skipped';

	const list = defineOperation({
		name: `${kind.plural}.list`,
		title: `List ${kind.nouns}`,
		summary: `List every ${kind.noun} with its names${kind.description ? ' and descriptions' : ''} per locale.`,
		role: 'approver',
		scope: 'content:read',
		readOnly: true,
		agent: 'allowed',
		input: z.object({}),
		output: z.array(shape),
		run: async (ctx) => (await store.list(ctx.db)).map(toShape)
	});

	const create = defineOperation({
		name: `${kind.plural}.create`,
		title: `Create ${kind.noun}`,
		summary: `Create a ${kind.noun}, after every other. ${skipped}${kind.description ? '; a description needs a name' : ''}. Without a slug, one is made from the name in the default locale.`,
		role: 'approver',
		scope: 'content:write',
		agent: 'allowed',
		uniqueField: 'slug',
		input: z.object({
			slug: slugField.optional(),
			translations: translationsInput
		}),
		output: shape,
		run: async (ctx, input) => {
			const values = readNames(input.translations);
			const name = auditName(namesFromInput(values, 'name'));
			const slug = await createSlug(ctx.db, store.table.slug, input.slug, name);
			const id = await store.create(ctx.db, { slug });
			await writeNames(ctx.db, id, values);
			await recordEvent(ctx.db, {
				action: `${kind.type}.created`,
				...audited(ctx, id),
				meta: { slug, name }
			});
			return adminShape(ctx.db, id);
		}
	});

	const update = defineOperation({
		name: `${kind.plural}.update`,
		title: `Update ${kind.noun}`,
		summary: `Change a ${kind.noun}'s names${kind.description ? ' and descriptions' : ''}. ${skipped}${kind.requireDefaultName ? ' and' : ';'} a locale left out is unchanged${kind.description ? ', and so is a description; one sent empty is removed' : ''}. ${notRemovable(kind.plural)}${kind.hidesUnnamed ? ` On one that holds published ${kind.holds.word}, a name in a language whose readers have none yet waits for your person, as it makes them appear, and it must be the only text the call changes.` : ''} The order is ${kind.plural}.reorder's. When an admin has put ${kind.review.type} under review, a change to one that holds published ${kind.holds.word} waits for your person.`,
		role: 'approver',
		scope: 'content:write',
		...(kind.hidesUnnamed && { strongScope: 'content:publish' }),
		input: z.object({
			id: z.string().uuid(),
			expectedUpdatedAt,
			translations: translationsInput
		}),
		output: shape,
		current: async (ctx, input) => {
			const table = store.table as PgTable & typeof store.table;
			const [row] = await ctx.db
				.select({ slug: store.table.slug, updatedAt: store.table.updatedAt })
				.from(table)
				.where(eq(store.table.id, input.id));
			if (!row) return null;
			const { stored, changed } = await readTranslationChange(ctx.db, input, translated);
			const published = await holdsPublished(ctx.db, input.id);
			const names = await namesOf(ctx.db, store.key, store.translations.name, input.id);
			return {
				...row,
				locales: [...changed.keys()],
				published,
				texts: published && kind.hidesUnnamed ? newTexts(stored, changed) : null,
				label: named(names, ctx.locale, row.slug)
			};
		},
		agent: kind.hidesUnnamed
			? (_input, current) => (current?.texts ? firstTextMode(current.texts) : 'allowed')
			: 'allowed',
		review: {
			type: kind.review.type,
			when: (_input, current) => !!current?.published && current.locales.length > 0
		},
		describe: (_input, current, locale) => {
			const { label, locales, texts } = current!;
			if (texts?.readers.length) {
				return m.pending_name_first(
					{ item: kind.sentences.item({ label }, { locale }), ...textWords(texts, locale) },
					{ locale }
				);
			}
			const what = kind.description ? m.pending_change_names_descriptions : m.pending_change_names;
			return reviewedChange(
				kind.sentences.item({ label }, { locale }),
				locales.length > 0 ? [what({ locales: locales.join(', ') }, { locale })] : [],
				locale
			);
		},
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			const { changed } = await readTranslationChange(ctx.db, input, translated);
			await writeNames(ctx.db, input.id, changed);
			if (changed.size === 0) return adminShape(ctx.db, input.id);
			await store.update(ctx.db, input.id, {});
			const result = await adminShape(ctx.db, input.id);
			await recordEvent(ctx.db, {
				action: `${kind.type}.updated`,
				...audited(ctx, input.id),
				meta: { name: auditName(result.names) }
			});
			return result;
		}
	});

	const EVERY = `ids must name every ${kind.noun}, each once`;

	/**
	 * Locks every row, in id order. `no key update`, not `update`: creating or moving an item takes a
	 * key-share lock on its category, and blocking that closes a cycle with the items' own reorders,
	 * which hold the parent and wait on its members.
	 */
	async function lockedOrder(db: Db) {
		const table = store.table as PgTable & typeof store.table;
		await db
			.select({ id: store.table.id })
			.from(table)
			.orderBy(asc(store.table.id))
			.for('no key update');
		const rows = await store.list(db);
		const held = await db
			.selectDistinct({ id: kind.holds.column })
			.from(kind.holds.column.table)
			.where(and(isNotNull(kind.holds.column), kind.review.published));
		return { rows, published: new Set(held.map((row) => row.id as string)) };
	}

	const reorder = defineOperation({
		name: `${kind.plural}.reorder`,
		title: `Reorder ${kind.nouns}`,
		summary: `Set the order of the ${kind.nouns}: ids is every ${kind.noun}, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put ${kind.review.type} under review, an order that moves a ${kind.short} holding published ${kind.holds.word} waits for your person.`,
		role: 'approver',
		scope: 'content:write',
		agent: 'allowed',
		input: z.object(orderInput),
		output: z.array(shape),
		current: async (ctx) => {
			const { rows, published } = await lockedOrder(ctx.db);
			return {
				order: rows.map((row) => row.id),
				published,
				labels: new Map(rows.map((row) => [row.id, named(row.names, ctx.locale, row.slug)]))
			};
		},
		review: {
			type: kind.review.type,
			when: movesPublished
		},
		describe: (input, current, locale) =>
			kind.sentences.reorder({ list: listed(input.ids, current?.labels, locale) }, { locale }),
		pin: pinOrder(EVERY),
		run: async (ctx, input) => {
			const order = (await lockedOrder(ctx.db)).rows.map((row) => row.id);
			requireOrder(input, order, EVERY);
			if (!sameOrder(input.ids, order)) {
				await store.reorder(ctx.db, input.ids);
				await recordEvent(ctx.db, {
					action: `${kind.type}.reordered`,
					actor: actorToAudit(ctx.actor),
					subjectType: kind.type,
					ip: ctx.ip,
					ua: ctx.ua,
					meta: { ids: input.ids }
				});
			}
			return (await store.list(ctx.db)).map(toShape);
		}
	});

	const remove = defineOperation({
		name: `${kind.plural}.delete`,
		title: `Delete ${kind.noun}`,
		summary: `Delete an empty ${kind.noun}. A ${kind.short} that still holds ${kind.holds.word} is refused.`,
		role: 'approver',
		scope: 'content:write',
		destructive: true,
		agent: 'allowed',
		input: z.object({ id: z.string().uuid() }),
		output: z.object({ deleted: z.literal(true) }),
		run: async (ctx, input) => {
			// Locked first: an insert into the category takes a key-share lock, so nothing arrives before the
			// delete.
			const table = store.table as PgTable & typeof store.table;
			const [row] = await ctx.db
				.select({ id: store.table.id })
				.from(table)
				.where(eq(store.table.id, input.id))
				.for('update');
			if (!row) throw new OpError('not_found');

			const [held] = await ctx.db
				.select({ id: kind.holds.column })
				.from(kind.holds.column.table)
				.where(eq(kind.holds.column, input.id))
				.limit(1);
			if (held) {
				throw new OpError('precondition', {
					field: 'id',
					detail: `${kind.short} has ${kind.holds.word}`
				});
			}

			const name = auditName(await namesOf(ctx.db, store.key, store.translations.name, input.id));
			if (!(await store.delete(ctx.db, input.id))) throw new OpError('not_found');
			await recordEvent(ctx.db, {
				action: `${kind.type}.deleted`,
				...audited(ctx, input.id),
				meta: name ? { name } : undefined
			});
			return { deleted: true as const };
		}
	});

	const removeTranslation = deleteTranslationOperation({
		name: `${kind.plural}.delete_translation`,
		title: `Remove ${kind.noun} translation`,
		summary: `${removalSummary(
			`a ${kind.noun}'s name${kind.description ? ' and description' : ''}`,
			`On a ${kind.short} that holds published ${kind.holds.word} it`
		)} ${
			kind.requireDefaultName
				? 'A removal that leaves no name in the default locale is refused.'
				: `While the ${kind.short} holds published ${kind.holds.word}, a removal that leaves no name in the default locale is refused: the portal shows a ${kind.short} only under a name in the reader's locale or the default one.`
		}`,
		role: 'approver',
		table: store.table,
		owner: store.key,
		action: kind.type,
		subjectType: kind.type,
		output: shape,
		published: (ctx, row) => holdsPublished(ctx.db, row.id),
		label: async (ctx, row) =>
			named(
				await namesOf(ctx.db, store.key, store.translations.name, row.id),
				ctx.locale,
				row.slug
			),
		item: kind.sentences.item,
		auditName: async (db, id) =>
			auditName(await namesOf(db, store.key, store.translations.name, id)),
		touch: (db, id) => store.update(db, id, {}),
		shape: (ctx, id) => adminShape(ctx.db, id),
		refuse: async (ctx, id, locale) => {
			const { defaultLocale } = getConfig();
			const names = await namesOf(ctx.db, store.key, store.translations.name, id);
			if (!(locale in names)) return;
			if (locale !== defaultLocale && defaultLocale in names) return;
			if (!kind.requireDefaultName && !(await holdsPublished(ctx.db, id))) return;
			throw new OpError('precondition', {
				field: 'locale',
				locale,
				detail: kind.requireDefaultName
					? 'a name in the default locale is required'
					: `the ${kind.short} holds published ${kind.holds.word} and would have no name in the default locale`
			});
		}
	});

	return { list, create, update, reorder, removeTranslation, delete: remove };
}
