import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { UPDATE_KINDS } from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createUpdate,
	deleteUpdate,
	getUpdateForAdmin,
	listUpdatesForAdmin,
	setUpdateSubprocessors,
	setUpdateTranslation,
	updateUpdate,
	type AdminUpdate
} from '../../content/updates';
import type { Db } from '../../db';
import { updatePost, updatePostSubprocessor } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	deleteInput,
	expectedUpdatedAt,
	idListField,
	lockCurrent,
	pinUpdatedAt,
	readTranslationInput,
	sameSet,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The updates editor's actions as operations (operations phase 2 spec), one to
 * one with `admin/updates/*`, so their audit events are the console's events.
 * Every content section is open to approvers, so every operation here needs
 * `approver`.
 */

const updateAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	kind: z.enum(UPDATE_KINDS),
	publishedAt: z.string().nullable(),
	translations: z.array(z.object({ locale: z.string(), title: z.string(), body: z.string() })),
	titles: z.record(z.string(), z.string()),
	subprocessorIds: z.array(z.string()),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

const withIsoDates = (row: AdminUpdate) => ({
	...withIsoUpdatedAt(row),
	publishedAt: row.publishedAt?.toISOString() ?? null
});

async function adminShape(db: Db, id: string) {
	const row = await getUpdateForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withIsoDates(row);
}

/**
 * The audit fields every event of an operation carries besides its meta. The
 * subject has always been `update_post` while the action reads `update.*`;
 * keeping both keeps continuity with existing rows.
 */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'update_post',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/** Two publication dates are the same when both are none or both name the same millisecond. */
const sameInstant = (a: string | null, b: string | null) =>
	a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

/** A date as the person reads it in a pending action: `YYYY-MM-DD HH:MM UTC`. */
function readable(iso: string): string {
	const utc = new Date(iso).toISOString();
	return `${utc.slice(0, 10)} ${utc.slice(11, 16)} UTC`;
}

export const listUpdates = defineOperation({
	name: 'updates.list',
	title: 'List updates',
	summary: 'List every update, draft, scheduled or live, with its translations.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(updateAdmin),
	run: async (ctx) => (await listUpdatesForAdmin(ctx.db)).map(withIsoDates)
});

export const getUpdate = defineOperation({
	name: 'updates.get',
	title: 'Get update',
	summary: 'Read one update, including the updatedAt an update must send back.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: updateAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createUpdateOp = defineOperation({
	name: 'updates.create',
	title: 'Create update',
	summary:
		'Create a draft update with no publication date. Give it a title and body with updates.set_translations.',
	role: 'approver',
	// A post is a draft until somebody dates it, and the create form has no
	// date: creating one shows nobody anything.
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField, kind: z.enum(UPDATE_KINDS) }),
	output: updateAdmin,
	run: async (ctx, input) => {
		const id = await createUpdate(ctx.db, input);
		await recordEvent(ctx.db, {
			action: 'update.created',
			...audited(ctx, id),
			meta: { slug: input.slug, kind: input.kind }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateUpdateOp = defineOperation({
	name: 'updates.update',
	title: 'Edit update',
	summary:
		"Change an update's slug, kind, publication date (ISO 8601 with offset, null for a draft) and announced subprocessors (the complete set of ids). Setting, moving or clearing the publication date, and changing the kind of a dated update, each wait for your person and must be the only change.",
	role: 'approver',
	uniqueField: 'slug',
	foreignKeyFields: {
		update_post_subprocessor_subprocessor_id_subprocessor_id_fk: 'subprocessorIds'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		kind: z.enum(UPDATE_KINDS),
		publishedAt: z.iso.datetime({ offset: true }).nullable(),
		subprocessorIds: idListField
	}),
	output: updateAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: updatePost.slug,
				kind: updatePost.kind,
				publishedAt: updatePost.publishedAt,
				updatedAt: updatePost.updatedAt
			})
			.from(updatePost)
			.where(eq(updatePost.id, input.id))
			// Locked: the mode and the pinned version are decided from this in the
			// operation's own transaction.
			.for('update');
		if (!row) return null;
		const links = await ctx.db
			.select({ subprocessorId: updatePostSubprocessor.subprocessorId })
			.from(updatePostSubprocessor)
			.where(eq(updatePostSubprocessor.postId, input.id));
		return {
			...row,
			publishedAt: row.publishedAt?.toISOString() ?? null,
			subprocessorIds: links.map((link) => link.subprocessorId)
		};
	},
	// A publication date is a person's decision (spec §The table): setting one
	// puts the post on the portal and in front of its subscribers, a future one
	// does so later by itself with nobody asked again, and moving or clearing
	// one changes what the portal shows. Subscribers follow a kind
	// (`notifySubscribers`), so on a dated post a new kind can mail a new set
	// of them, and is decided the same way. What the person confirms must be
	// exactly what the description says, so either must be the only change, as
	// in `controls.update`; a date change keeps its own rule and field.
	agent: (input, current) => {
		if (!current) return 'allowed';
		const dating = !sameInstant(input.publishedAt, current.publishedAt);
		const rekinding = current.publishedAt !== null && input.kind !== current.kind;
		if (!dating && !rekinding) return 'allowed';
		const nothingElse =
			input.slug === current.slug &&
			(!dating || input.kind === current.kind) &&
			sameSet(input.subprocessorIds, current.subprocessorIds);
		if (!nothingElse) {
			throw new OpError('invalid', {
				field: dating ? 'publishedAt' : 'kind',
				detail: dating
					? 'a publication date must change nothing else; save the other changes first, then ask for the date alone'
					: 'the kind of a dated update must change nothing else; save the other changes first, then ask for the kind alone'
			});
		}
		return 'confirm';
	},
	// `notifySubscribers` mails only subscribers to the post's kind who have not
	// yet been told of it, once it is live: "may be emailed" is what holds on
	// every deployment, with or without a mail server.
	describe: (input, current) => {
		const slug = current?.slug ?? input.slug;
		if (current && sameInstant(input.publishedAt, current.publishedAt)) {
			return `Move the update ${slug} from ${current.kind} to ${input.kind} updates; subscribers to ${input.kind} updates may be emailed about it`;
		}
		if (input.publishedAt === null) return `Withdraw the update ${slug} from the portal`;
		if (current?.publishedAt) {
			return `Move the update ${slug} to ${readable(input.publishedAt)}; subscribers to ${input.kind} updates may be emailed about it again`;
		}
		return `Publish the update ${slug} on ${readable(input.publishedAt)}; from then it can appear on the portal, and subscribers to ${input.kind} updates may be emailed about it`;
	},
	// An update's version moves with any edit, so a publish confirmed after the
	// post changed fails as stale rather than publishing what nobody read.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		const publishedAt = input.publishedAt === null ? null : new Date(input.publishedAt);
		await updateUpdate(ctx.db, input.id, { slug: input.slug, kind: input.kind, publishedAt });
		// The complete set every time, as the console submits it.
		await setUpdateSubprocessors(ctx.db, input.id, input.subprocessorIds);
		// The id list, not a count (backlog META-ID-LISTS): which subprocessors a
		// post named is what a customer asking about their own data wants. The
		// date is an ISO string, as the console has always written it.
		const meta = {
			slug: input.slug,
			kind: input.kind,
			publishedAt: publishedAt?.toISOString() ?? null,
			subprocessorIds: input.subprocessorIds
		};
		await recordEvent(ctx.db, {
			action: resolveMetaAction(
				'update',
				meta,
				(data) => data.publishedAt !== null && Date.parse(data.publishedAt) <= ctx.now.getTime()
			),
			...audited(ctx, input.id),
			meta: { ...meta, ...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia }) }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setUpdateTranslations = defineOperation({
	name: 'updates.set_translations',
	title: 'Set update translations',
	summary:
		"Write an update's title and body (both required) per locale. A locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: updateAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, { required: ['title', 'body'] });
		for (const [locale, entry] of values) {
			await setUpdateTranslation(ctx.db, input.id, locale, {
				title: entry.title!,
				body: entry.body!
			});
		}
		await updateUpdate(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('update'),
			...audited(ctx, input.id),
			meta: { locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteUpdateOp = defineOperation({
	name: 'updates.delete',
	title: 'Delete update',
	summary:
		'Delete an update and its translations. Deleting a published or scheduled one waits for your person to confirm it.',
	role: 'approver',
	destructive: true,
	// A dated post is published for this purpose whether or not its date has
	// come (spec §Left to the builder): a scheduled one goes out by itself, so
	// deleting it cancels an announcement, which is the person's to confirm.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: updatePost.slug,
				publishedAt: updatePost.publishedAt,
				updatedAt: updatePost.updatedAt
			})
			.from(updatePost)
			.where(eq(updatePost.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a date cannot slip in between.
			.for('update');
		return row
			? { ...row, scheduled: row.publishedAt !== null && row.publishedAt > ctx.now }
			: null;
	},
	agent: (_input, current) => (current?.publishedAt ? 'confirm' : 'allowed'),
	describe: (input, current) =>
		`Delete the ${current?.scheduled ? 'scheduled' : 'published'} update ${current?.slug ?? input.id}`,
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		}
		if (!(await deleteUpdate(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'update.deleted',
			...audited(ctx, input.id),
			// Only a confirmed delete has anything to say: a console delete keeps the
			// event without meta.
			meta: ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : undefined
		});
		return { deleted: true as const };
	}
});

export const UPDATE_OPERATIONS = [
	listUpdates,
	getUpdate,
	createUpdateOp,
	updateUpdateOp,
	setUpdateTranslations,
	deleteUpdateOp
];
