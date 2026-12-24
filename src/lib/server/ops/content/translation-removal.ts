import { m } from '#lib/paraglide/messages.js';
import { and, eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { languageName } from '../../../i18n/locale';
import { recordEvent } from '../../audit';
import type { Db } from '../../db';
import { actorToAudit, defineOperation, type OpContext, type Role } from '../define';
import { OpError } from '../errors';
import type { Locale } from '../sentences';
import { expectedUpdatedAt, lockCurrent, pinUpdatedAt, type Versioned } from './shared';

/** Not only the enabled locales: a text can outlive the language it was written in. */
export const localeField = z.string().regex(/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/);

export async function deleteTranslation(
	db: Db,
	owner: PgColumn,
	id: string,
	locale: string
): Promise<boolean> {
	const table = owner.table as PgTable & { locale: PgColumn };
	const gone = await db
		.delete(table)
		.where(and(eq(owner, id), eq(table.locale, locale)))
		.returning({ locale: table.locale });
	return gone.length > 0;
}

async function requireStored(db: Db, owner: PgColumn, id: string, locale: string) {
	const table = owner.table as PgTable & { locale: PgColumn };
	const [row] = await db
		.select({ locale: table.locale })
		.from(table)
		.where(and(eq(owner, id), eq(table.locale, locale)));
	if (!row) throw new OpError('not_found');
}

export const removalSummary = (texts: string, waits: string) =>
	`Remove ${texts} in one locale. It cannot be undone, and a locale with nothing stored is not found. ${waits} waits for your person: readers of that locale then get another locale's text, or none.`;

interface Removal<T extends Versioned, O extends z.ZodType> {
	/** Permanent. */
	name: string;
	title: string;
	summary: string;
	role: Role;
	table: T;
	owner: PgColumn;
	/** Permanent: the audit action is `<action>.translation_removed`. */
	action: string;
	subjectType: string;
	output: O;
	published: (ctx: OpContext, row: T['$inferSelect']) => boolean | Promise<boolean>;
	label: (ctx: OpContext, row: T['$inferSelect']) => string | Promise<string>;
	item: (inputs: { label: string }, options: { locale: Locale }) => string;
	auditName: (db: Db, id: string) => Promise<string | null | undefined>;
	touch: (db: Db, id: string) => Promise<unknown>;
	shape: (ctx: OpContext, id: string) => Promise<z.infer<O>>;
	/** Throws for a locale whose text the row cannot be without. */
	refuse?: (ctx: OpContext, id: string, locale: string) => void | Promise<void>;
}

/** `current` runs every check `run` does, so nobody is asked to confirm what would be refused. */
export function deleteTranslationOperation<T extends Versioned, O extends z.ZodType>(
	spec: Removal<T, O>
) {
	const locked = async (ctx: OpContext, input: { id: string; expectedUpdatedAt: string }) =>
		lockCurrent(ctx.db, spec.table, input.id, input.expectedUpdatedAt);

	return defineOperation({
		name: spec.name,
		title: spec.title,
		summary: spec.summary,
		role: spec.role,
		scope: 'content:write',
		strongScope: 'content:publish',
		destructive: true,
		input: z.object({ id: z.string().uuid(), expectedUpdatedAt, locale: localeField }),
		output: spec.output,
		current: async (ctx, input) => {
			const row = await locked(ctx, input);
			await spec.refuse?.(ctx, input.id, input.locale);
			await requireStored(ctx.db, spec.owner, input.id, input.locale);
			return {
				updatedAt: row.updatedAt,
				published: await spec.published(ctx, row),
				label: await spec.label(ctx, row)
			};
		},
		agent: (_input, current) => (current.published ? 'confirm' : 'allowed'),
		describe: (input, current, locale) =>
			m.pending_translation_remove(
				{
					item: spec.item({ label: current.label }, { locale }),
					language: languageName(input.locale, locale)
				},
				{ locale }
			),
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			await locked(ctx, input);
			await spec.refuse?.(ctx, input.id, input.locale);
			const name = (await spec.auditName(ctx.db, input.id)) ?? undefined;
			if (!(await deleteTranslation(ctx.db, spec.owner, input.id, input.locale))) {
				throw new OpError('not_found');
			}
			await spec.touch(ctx.db, input.id);
			await recordEvent(ctx.db, {
				action: `${spec.action}.translation_removed`,
				actor: actorToAudit(ctx.actor),
				subjectType: spec.subjectType,
				subjectId: input.id,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { name, locales: [input.locale], ...ctx.confirmation }
			});
			return spec.shape(ctx, input.id);
		}
	});
}
