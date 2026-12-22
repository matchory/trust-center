import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '../sentences';
import { and, asc, eq, isNotNull, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { recordEvent } from '../../audit';
import { getConfig } from '../../config';
import type { CategoryRow, CategoryStore } from '../../content/categories';
import type { Db } from '../../db';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import type { ReviewType } from '../review';
import {
	NOT_REMOVABLE,
	auditName,
	createSlug,
	expectedUpdatedAt,
	named,
	namesFromInput,
	namesOf,
	orderListField,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	requireEvery,
	reviewedChange,
	sameMembers,
	sameOrder,
	translationsInput,
	withIsoUpdatedAt,
	listed
} from './shared';

/**
 * The list, create, update, reorder and delete operations of a kind of category (FAQ
 * categories, document categories, control groups), one to one with its
 * console page, so their audit events are the console's events. A category has
 * no published state, so every operation is open to an agent unless its type
 * is under review; what nobody may do is delete one that still holds anything.
 */
export interface CategoryKind {
	/** The operations' prefix, permanent: `answer_categories`. */
	plural: string;
	/** The audit subject and action prefix, permanent: `answer_category`. */
	type: string;
	/** What a person calls one, and many: `FAQ category`, `FAQ categories`. */
	noun: string;
	nouns: string;
	/** What the person reads when a change to one waits for them. */
	sentences: {
		item: (inputs: { label: string }, options: { locale: Locale }) => string;
		reorder: (inputs: { list: string }, options: { locale: Locale }) => string;
	};
	/** The word a refusal to delete uses for one: `category`, `group`. */
	short: string;
	store: CategoryStore;
	/**
	 * What a category holds, which a delete must refuse: the column naming the
	 * category, and the word for them. Checked under a lock rather than left to
	 * the foreign key, because two of the three cascade.
	 */
	holds: { column: PgColumn; word: string };
	/** Renaming a category that holds a published item changes a heading visitors read. */
	review: { type: ReviewType; published: SQL };
	/** A control group carries a description per locale beside its name. */
	description: boolean;
	/**
	 * Whether a name in the default locale is required, on create and on
	 * update alike, so that name can never be emptied. The portal's document
	 * list skips a document category with none for every visitor whose language
	 * it has no name in either, while the request page still offers its
	 * documents. The FAQ falls back to a name in any locale, and keeps the rule
	 * so its headings are in the deployment's language wherever one was given.
	 * Control groups have no such rule.
	 */
	requireDefaultName: boolean;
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

	/** The audit fields every event of an operation carries besides its meta. */
	const audited = (ctx: OpContext, id: string) => ({
		actor: actorToAudit(ctx.actor),
		subjectType: kind.type,
		subjectId: id,
		ip: ctx.ip,
		ua: ctx.ua
	});

	/** What a call writes: a locale with nothing in it is skipped. */
	const readNames = (translations: Record<string, Record<string, string>>) =>
		readTranslationInput(translations, translated);

	async function writeNames(db: Db, id: string, values: ReturnType<typeof readNames>) {
		const { defaultLocale } = getConfig();
		if (kind.requireDefaultName && !values.has(defaultLocale)) {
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
		? 'A name in the default locale is required; a locale with an empty name is skipped'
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
		// No position: a new one goes last, and the order is `reorder`'s alone.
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
		summary: `Change a ${kind.noun}'s names${kind.description ? ' and descriptions' : ''}. ${skipped}${kind.requireDefaultName ? ' and' : ';'} a locale left out is unchanged. ${NOT_REMOVABLE} The order is ${kind.plural}.reorder's. When an admin has put ${kind.review.type} under review, a change to one that holds published ${kind.holds.word} waits for your person.`,
		role: 'approver',
		scope: 'content:write',
		agent: 'allowed',
		// No position: one write path to the order (`reorder`), so one place for
		// its agent rule. An old client's position is stripped and ignored.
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
			await readTranslationChange(ctx.db, input, translated);
			const [held] = await ctx.db
				.select({ id: kind.holds.column })
				.from(kind.holds.column.table)
				.where(and(eq(kind.holds.column, input.id), kind.review.published))
				.limit(1);
			const names = await namesOf(ctx.db, store.key, store.translations.name, input.id);
			return { ...row, published: !!held, label: named(names, ctx.locale, row.slug) };
		},
		review: {
			type: kind.review.type,
			when: (input, current) => !!current?.published && readNames(input.translations).size > 0
		},
		describe: (input, current, locale) => {
			const locales = [...readNames(input.translations).keys()];
			const what = kind.description ? m.pending_change_names_descriptions : m.pending_change_names;
			return reviewedChange(
				kind.sentences.item({ label: current!.label }, { locale }),
				locales.length > 0 ? [what({ locales: locales.join(', ') }, { locale })] : [],
				locale
			);
		},
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			const values = await readTranslationChange(ctx.db, input, translated);
			// Moves the version even when no locale has a name to write: an update
			// is recorded, so the version a caller holds is stale after it.
			await store.update(ctx.db, input.id, {});
			await writeNames(ctx.db, input.id, values);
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
	 * Every row of the list, locked, in the order the console and the portal
	 * show (position, then slug), with the ones holding published items.
	 *
	 * A list has no parent row whose lock could stand for it, so this locks
	 * every row, in id order, which no write changes: two reorders queue on the
	 * same first row, and every other write to a category holds one category
	 * row at most. The lock is `no key update`, which is what the position
	 * writes take anyway, and not `update`: a document, control or answer
	 * created in a category or moved into one checks its foreign key with a
	 * key-share lock on the category, and `update` would make that wait here.
	 * It would close a cycle: `controls.reorder` and `answers.reorder` hold
	 * their parent's row and wait on its members, and a member being moved into
	 * a category this holds would wait on this while holding itself.
	 * `documents.reorder` takes its documents before its category, so it holds
	 * nothing this waits for once it waits here. `category-reorder-lock-order`
	 * runs each of those against this.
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
		// No strong scope, as `update` has none: an API client renames and orders
		// with `content:write`, and review never applies to one.
		scope: 'content:write',
		// Order changes no text and no visibility, so it is the agent's to set;
		// only under review does moving one that holds published items wait,
		// as renaming it does.
		agent: 'allowed',
		input: z.object({
			ids: orderListField,
			// The order the caller last read, as `expectedUpdatedAt` is a row's
			// version. The console posts the order its list loaded, and a pending
			// reorder carries the one it was described from; optional for a caller
			// that means to set the order whatever it now is.
			expectedOrder: orderListField.optional()
		}),
		output: z.array(shape),
		// The mode is decided from what this reads, so it reads under the locks
		// `run` then holds in the same transaction.
		current: async (ctx) => {
			const { rows, published } = await lockedOrder(ctx.db);
			return {
				order: rows.map((row) => row.id),
				published,
				labels: new Map(rows.map((row) => [row.id, named(row.names, ctx.locale, row.slug)]))
			};
		},
		// A list that does not name every row is refused by `pin`, not queued
		// for a person to confirm something that cannot apply.
		review: {
			type: kind.review.type,
			when: (input, current) =>
				!!current &&
				sameMembers(input.ids, current.order) &&
				input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id)
		},
		// `pin` has refused any id the list does not hold, so every one has a name.
		describe: (input, current, locale) =>
			kind.sentences.reorder({ list: listed(input.ids, current?.labels, locale) }, { locale }),
		// A waiting reorder is pinned to the order it was described from, so
		// confirming it after somebody reordered the list fails rather than
		// undoing their order. An order the agent sent must be that one: a stale
		// one is a conflict at once, not a request that fails later.
		pin: (input, current) => {
			if (!current) return input;
			if (input.expectedOrder && !sameOrder(input.expectedOrder, current.order)) {
				throw new OpError('conflict', { field: 'expectedOrder' });
			}
			requireEvery(input.ids, current.order, 'ids', EVERY);
			return { ...input, expectedOrder: current.order };
		},
		run: async (ctx, input) => {
			const order = (await lockedOrder(ctx.db)).rows.map((row) => row.id);
			if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
				throw new OpError('conflict', { field: 'expectedOrder' });
			}
			requireEvery(input.ids, order, 'ids', EVERY);
			// The order that stands: nothing is written, and above all no event.
			if (!sameOrder(input.ids, order)) {
				await store.reorder(ctx.db, input.ids);
				// About the list, not one category: no subject id, and no name.
				await recordEvent(ctx.db, {
					action: `${kind.type}.reordered`,
					actor: actorToAudit(ctx.actor),
					subjectType: kind.type,
					ip: ctx.ip,
					ua: ctx.ua,
					meta: { ids: input.ids, ...ctx.confirmation }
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
			// Locked first: inserting what a category holds takes a key-share lock on
			// it, so nothing can arrive between the check and the delete. Checked
			// here rather than left to the foreign key, because a document's and a
			// control's cascade: deleting a non-empty category would destroy them,
			// published ones included, and write no event for any.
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

			// Read before the row goes: the event names what was deleted, as it read.
			const name = auditName(await namesOf(ctx.db, store.key, store.translations.name, input.id));
			// Only a row that went is recorded: the log is append-only.
			if (!(await store.delete(ctx.db, input.id))) throw new OpError('not_found');
			await recordEvent(ctx.db, {
				action: `${kind.type}.deleted`,
				...audited(ctx, input.id),
				meta: name ? { name } : undefined
			});
			return { deleted: true as const };
		}
	});

	return { list, create, update, reorder, delete: remove };
}
