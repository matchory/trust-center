import { z } from 'zod';
import { translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import type { Db } from '../../db';
import { actorToAudit, defineOperation, type OpContext, type Role } from '../define';
import type { ReviewType } from '../review';
import type { Locale } from '../sentences';
import {
	expectedUpdatedAt,
	pinUpdatedAt,
	readTranslationChange,
	reviewedText,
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
	published: (ctx: OpContext, row: T['$inferSelect']) => boolean | Promise<boolean>;
	label: (ctx: OpContext, row: T['$inferSelect']) => string | Promise<string>;
	item: (inputs: { label: string }, options: { locale: Locale }) => string;
	auditName: (db: Db, id: string) => Promise<string | null | undefined>;
	touch: (db: Db, id: string) => Promise<unknown>;
	shape: (ctx: OpContext, id: string) => Promise<z.infer<O>>;
}

export const translated = <T extends Versioned, O extends z.ZodType>(spec: Translated<T, O>) =>
	spec;

/** Only texts that differ from the stored ones are written, recorded, and wait under review. */
export function setTranslationsOperation<T extends Versioned, O extends z.ZodType>(
	spec: Translated<T, O> & {
		/** Permanent. */
		name: string;
		title: string;
		summary: string;
		review: ReviewType;
		write: (db: Db, id: string, values: TranslationValues) => Promise<unknown>;
	}
) {
	return defineOperation({
		name: spec.name,
		title: spec.title,
		summary: spec.summary,
		role: spec.role,
		scope: 'content:write',
		agent: 'allowed',
		input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
		output: spec.output,
		current: async (ctx, input) => {
			const { row, changed } = await readTranslationChange(ctx.db, input, spec);
			return {
				updatedAt: row.updatedAt,
				locales: [...changed.keys()],
				published: await spec.published(ctx, row),
				label: await spec.label(ctx, row)
			};
		},
		review: {
			type: spec.review,
			when: (_input, current) => current.published && current.locales.length > 0
		},
		describe: (_input, current, locale) =>
			reviewedText(spec.item({ label: current.label }, { locale }), current.locales, locale),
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
