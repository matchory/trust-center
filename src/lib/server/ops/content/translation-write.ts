import { m } from '#lib/paraglide/messages.js';
import { z } from 'zod';
import { recordEvent } from '../../audit';
import { translationAction } from '../../audit/naming';
import type { Db } from '../../db';
import { actorToAudit, defineOperation, type OpContext, type Role } from '../define';
import type { ReviewType } from '../review';
import type { Locale } from '../sentences';
import {
	expectedUpdatedAt,
	firstTextMode,
	newTexts,
	pinUpdatedAt,
	readTranslationChange,
	reviewedText,
	textWords,
	translationsInput,
	type TranslatedFields,
	type TranslationValues,
	type Versioned
} from './shared';

/** What writing and removing a content type's texts have in common. */
export interface Translated<T extends Versioned, O extends z.ZodType> extends TranslatedFields<T> {
	role: Role;
	/** Permanent: the audit actions are `<action>.translation.updated` and `.translation_removed`. */
	action: string;
	subjectType: string;
	output: O;
	/** `null` where only the console shows the texts: nothing then waits. */
	published: ((ctx: OpContext, row: T['$inferSelect']) => boolean | Promise<boolean>) | null;
	label: (ctx: OpContext, row: T['$inferSelect']) => string | Promise<string>;
	item: (inputs: { label: string }, options: { locale: Locale }) => string;
	auditName: (db: Db, id: string) => Promise<string | null | undefined>;
	touch: (db: Db, id: string) => Promise<unknown>;
	shape: (ctx: OpContext, id: string) => Promise<z.infer<O>>;
}

export const translated = <T extends Versioned, O extends z.ZodType>(spec: Translated<T, O>) =>
	spec;

/**
 * Only texts that differ from the stored ones are written, recorded, and wait under review. The first
 * one readers of a locale get of a published item shows it to them, so it waits as a publish does.
 */
export function setTranslationsOperation<T extends Versioned, O extends z.ZodType>(
	spec: Translated<T, O> & {
		/** Permanent. */
		name: string;
		title: string;
		summary: string;
		review: ReviewType | null;
		/** `null` where readers see the item without a text too. */
		firstText: {
			shows: (row: T['$inferSelect']) => boolean;
			sentence?: (
				current: { row: T['$inferSelect']; label: string; now: Date },
				words: ReturnType<typeof textWords>,
				locale: Locale
			) => string;
		} | null;
		write: (db: Db, id: string, values: TranslationValues) => Promise<unknown>;
	}
) {
	return defineOperation({
		name: spec.name,
		title: spec.title,
		summary: spec.summary,
		role: spec.role,
		scope: 'content:write',
		...(spec.firstText && { strongScope: 'content:publish' }),
		input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
		output: spec.output,
		current: async (ctx, input) => {
			const { row, stored, changed } = await readTranslationChange(ctx.db, input, spec);
			return {
				row,
				now: ctx.now,
				updatedAt: row.updatedAt,
				texts: spec.firstText?.shows(row) ? newTexts(stored, changed) : null,
				locales: [...changed.keys()],
				published: (await spec.published?.(ctx, row)) ?? false,
				label: await spec.label(ctx, row)
			};
		},
		agent: spec.firstText
			? (_input, { texts }) => (texts ? firstTextMode(texts) : 'allowed')
			: 'allowed',
		...(spec.review && {
			review: {
				type: spec.review,
				when: (_input: unknown, current: { published: boolean; locales: string[] }) =>
					current.published && current.locales.length > 0
			}
		}),
		describe: (_input, current, locale) => {
			const item = spec.item({ label: current.label }, { locale });
			if (!current.texts?.readers.length) return reviewedText(item, current.locales, locale);
			const words = textWords(current.texts, locale);
			return (
				spec.firstText?.sentence?.(current, words, locale) ??
				m.pending_text_first({ ...words, item }, { locale })
			);
		},
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			const { changed } = await readTranslationChange(ctx.db, input, spec);
			if (changed.size > 0) {
				await spec.write(ctx.db, input.id, changed);
				await spec.touch(ctx.db, input.id);
				await recordEvent(ctx.db, {
					action: translationAction(spec.action),
					actor: actorToAudit(ctx.actor),
					subjectType: spec.subjectType,
					subjectId: input.id,
					ip: ctx.ip,
					ua: ctx.ua,
					meta: {
						name: (await spec.auditName(ctx.db, input.id)) ?? undefined,
						locales: [...changed.keys()]
					}
				});
			}
			return spec.shape(ctx, input.id);
		}
	});
}
