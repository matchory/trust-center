import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '../sentences';
import { and, eq, type SQL } from 'drizzle-orm';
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
	pinUpdatedAt,
	positionField,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

export interface CategoryKind {
	/** Permanent. */
	plural: string;
	/** Permanent. */
	type: string;
	noun: string;
	nouns: string;
	sentences: {
		item: (inputs: { label: string }, options: { locale: Locale }) => string;
	};
	short: string;
	store: CategoryStore;
	/** Checked under a lock, not left to the foreign key: two of the three cascade. */
	holds: { column: PgColumn; word: string };
	review: { type: ReviewType; published: SQL };
	description: boolean;
	/** The portal skips a document category that has no name in the reader's or the default locale. */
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

	const audited = (ctx: OpContext, id: string) => ({
		actor: actorToAudit(ctx.actor),
		subjectType: kind.type,
		subjectId: id,
		ip: ctx.ip,
		ua: ctx.ua
	});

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
		summary: `Create a ${kind.noun}. ${skipped}${kind.description ? '; a description needs a name' : ''}. Without a slug, one is made from the name in the default locale.`,
		role: 'approver',
		scope: 'content:write',
		agent: 'allowed',
		uniqueField: 'slug',
		input: z.object({
			slug: slugField.optional(),
			position: positionField.default(0),
			translations: translationsInput
		}),
		output: shape,
		run: async (ctx, input) => {
			const values = readNames(input.translations);
			const name = auditName(namesFromInput(values, 'name'));
			const slug = await createSlug(ctx.db, store.table.slug, input.slug, name);
			const id = await store.create(ctx.db, { slug, position: input.position });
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
		summary: `Change a ${kind.noun}'s position and names. ${skipped}${kind.requireDefaultName ? ' and' : ';'} a locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put ${kind.review.type} under review, a change to one that holds published ${kind.holds.word} waits for your person.`,
		role: 'approver',
		scope: 'content:write',
		agent: 'allowed',
		input: z.object({
			id: z.string().uuid(),
			expectedUpdatedAt,
			position: positionField.optional(),
			translations: translationsInput
		}),
		output: shape,
		current: async (ctx, input) => {
			const table = store.table as PgTable & typeof store.table;
			const [row] = await ctx.db
				.select({
					slug: store.table.slug,
					position: store.table.position,
					updatedAt: store.table.updatedAt
				})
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
			when: (input, current) =>
				!!current?.published &&
				((input.position !== undefined && input.position !== current.position) ||
					readNames(input.translations).size > 0)
		},
		describe: (input, current, locale) => {
			const locales = [...readNames(input.translations).keys()];
			const what = kind.description ? m.pending_change_names_descriptions : m.pending_change_names;
			return reviewedChange(
				kind.sentences.item({ label: current!.label }, { locale }),
				[
					...(locales.length > 0 ? [what({ locales: locales.join(', ') }, { locale })] : []),
					...(input.position !== undefined && input.position !== current!.position
						? [`position from ${current!.position} to ${input.position}`]
						: [])
				],
				locale
			);
		},
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			const values = await readTranslationChange(ctx.db, input, translated);
			await store.update(ctx.db, input.id, {
				...(input.position !== undefined && { position: input.position })
			});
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

	return { list, create, update, delete: remove };
}
