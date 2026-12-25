import { m } from '#lib/paraglide/messages.js';
import { z } from 'zod';
import type { SubjectKind } from '../../../admin/audit-subject';
import { recordEvent } from '../../audit';
import type { Db } from '../../db';
import { actorToAudit, defineOperation, requireStaffId, type OpContext } from '../define';
import type { Locale } from '../sentences';
import { expectedUpdatedAt, lockCurrent, pinUpdatedAt, type Label, type Versioned } from './shared';

interface Review<T extends Versioned, O extends z.ZodType> {
	/** Permanent. */
	name: string;
	/** As in "Mark control reviewed". */
	noun: string;
	table: T;
	/** Permanent: the audit action is `<subjectType>.reviewed`. */
	subjectType: SubjectKind;
	output: O;
	label: (ctx: OpContext, row: T['$inferSelect']) => Label | Promise<Label>;
	item: (inputs: { label: string }, options: { locale: Locale }) => string;
	auditName: (db: Db, id: string) => Promise<string | null | undefined>;
	mark: (
		db: Db,
		id: string,
		review: { reviewedAt: Date; reviewedByStaffId: string }
	) => Promise<unknown>;
	shape: (ctx: OpContext, id: string) => Promise<z.infer<O>>;
}

export function markReviewedOperation<T extends Versioned, O extends z.ZodType>(
	spec: Review<T, O>
) {
	return defineOperation({
		name: spec.name,
		title: `Mark ${spec.noun} reviewed`,
		summary: `Record that someone has read this ${spec.noun} and it still holds. It waits for your person to confirm it: a review is a claim made in their name. Editing does not count as a review.`,
		role: 'approver',
		scope: null,
		input: z.object({ id: z.string().uuid(), expectedUpdatedAt }),
		output: spec.output,
		current: async (ctx, input) => {
			const row = await lockCurrent(ctx.db, spec.table, input.id, input.expectedUpdatedAt);
			return { updatedAt: row.updatedAt, label: await spec.label(ctx, row) };
		},
		agent: 'confirm',
		describe: (_input, current, locale) =>
			m.pending_reviewed(
				{ item: spec.item({ label: current.label(locale) }, { locale }) },
				{ locale }
			),
		pin: pinUpdatedAt,
		run: async (ctx, input) => {
			await lockCurrent(ctx.db, spec.table, input.id, input.expectedUpdatedAt);
			await spec.mark(ctx.db, input.id, {
				reviewedAt: new Date(),
				reviewedByStaffId: requireStaffId(ctx.actor)
			});
			const name = (await spec.auditName(ctx.db, input.id)) ?? undefined;
			await recordEvent(ctx.db, {
				action: `${spec.subjectType}.reviewed`,
				actor: actorToAudit(ctx.actor),
				subjectType: spec.subjectType,
				subjectId: input.id,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { name }
			});
			return spec.shape(ctx, input.id);
		}
	});
}
