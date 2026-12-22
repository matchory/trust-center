import { m } from '#lib/paraglide/messages.js';
import type { Locale, Word } from '../sentences';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
	ANNOUNCED_CHANGES,
	UPDATE_KINDS,
	type AnnouncedChange,
	type UpdateKind
} from '../../../content-types';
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
import {
	subprocessor,
	updatePost,
	updatePostSubprocessor,
	updatePostTranslation
} from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	NOT_REMOVABLE,
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	ID_LIST_MAX,
	lockCurrent,
	named,
	quoted,
	namesFromInput,
	namesOf,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	reviewedText,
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
	subprocessors: z.array(z.object({ id: z.string(), direction: z.enum(ANNOUNCED_CHANGES) })),
	updatedAt: z.string()
});

/**
 * The subprocessors a post names and what it says about each: taken on
 * (`added`) or let go (`removed`). Notice coverage reads exactly this, so a
 * post counts for the change it says it announces and for no other.
 */
const announcedField = z
	.array(z.object({ id: z.string().uuid(), direction: z.enum(ANNOUNCED_CHANGES) }))
	.max(ID_LIST_MAX)
	.refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
		message: 'a subprocessor is named once, with one direction'
	});

/** A link as one comparable value, so a changed direction counts as a change. */
const announcedKeys = (items: readonly { id: string; direction: string }[]) =>
	items.map((item) => `${item.id}:${item.direction}`);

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

/** An update's title per locale: the name a person reads it by. */
const titlesOf = (db: Db, id: string) =>
	namesOf(db, updatePostTranslation.postId, updatePostTranslation.title, id);

const TRANSLATED = {
	table: updatePost,
	owner: updatePostTranslation.postId,
	required: ['title', 'body']
} as const;

/** What `updates.update` names when it waits under review; date and kind have their own rule. */
const REVIEWED = { slug: m.pending_field_slug, subprocessors: m.pending_field_announced } as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setUpdateTranslation(db, id, locale, { title: entry.title!, body: entry.body! });
	}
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

/**
 * The input with its links as `announcedKeys`, to compare with `current`; left
 * out, they are the ones that stand, so an omission is no change.
 */
const comparable = <I extends { subprocessors?: { id: string; direction: string }[] }>(
	input: I,
	current: { subprocessors: string[] }
) => ({
	...input,
	subprocessors: input.subprocessors ? announcedKeys(input.subprocessors) : current.subprocessors
});

const ANNOUNCES = {
	added: {
		now: m.pending_announce_added,
		instead: m.pending_announce_added_instead,
		dropped: m.pending_announce_added_dropped
	},
	removed: {
		now: m.pending_announce_removed,
		instead: m.pending_announce_removed_instead,
		dropped: m.pending_announce_removed_dropped
	}
} as const;

/**
 * What a call changes in the announced subprocessors, link by link, each
 * subprocessor by name and each with the change it is about, so the person
 * confirms exactly which notices the post will count for.
 */
function linkChanges(
	next: readonly { id: string; direction: AnnouncedChange }[],
	now: readonly { id: string; direction: string }[],
	names: Record<string, string>,
	locale: Locale
): string[] {
	const name = (id: string) => quoted(names[id] ?? null, id);
	const before = new Map(now.map((link) => [link.id, link.direction as AnnouncedChange]));
	const after = new Map(next.map((link) => [link.id, link.direction]));
	const changes: string[] = [];
	for (const [id, direction] of after) {
		const was = before.get(id);
		if (was === direction) continue;
		changes.push(ANNOUNCES[direction][was ? 'instead' : 'now']({ name: name(id) }, { locale }));
	}
	for (const [id, was] of before) {
		if (!after.has(id)) {
			changes.push(ANNOUNCES[was].dropped({ name: name(id) }, { locale }));
		}
	}
	return changes;
}

/** Two publication dates are the same when both are none or both name the same millisecond. */
const sameInstant = (a: string | null, b: string | null) =>
	a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

/** An update's kind in a pending action's sentence. */
const KIND_WORD: Record<UpdateKind, Word> = {
	document: m.pending_kind_document,
	subprocessor: m.pending_kind_subprocessor,
	certification: m.pending_kind_certification,
	advisory: m.pending_kind_advisory
};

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
	scope: 'content:read',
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
	scope: 'content:read',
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
		'Create a draft update with no publication date, with its title and body per locale. Without a slug, one is made from the title in the default locale.',
	role: 'approver',
	scope: 'content:write',
	// A post is a draft until somebody dates it, and the create form has no
	// date: creating one shows nobody anything.
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField.optional(),
		kind: z.enum(UPDATE_KINDS),
		translations: translationsInput.optional()
	}),
	output: updateAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const titles = namesFromInput(values, 'title');
		const name = auditName(titles);
		const slug = await createSlug(ctx.db, updatePost.slug, input.slug, name);
		const id = await createUpdate(ctx.db, { slug, kind: input.kind });
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'update.created',
			...audited(ctx, id),
			meta: { slug, name, kind: input.kind }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateUpdateOp = defineOperation({
	name: 'updates.update',
	title: 'Edit update',
	summary:
		"Change an update's slug, kind, publication date (ISO 8601 with offset, null for a draft) and announced subprocessors: the complete set, each with the change the update announces (added or removed), which is what the subprocessor list's notice warnings read; left out, they are unchanged. Setting, moving or clearing the publication date, and changing the kind of a dated update, each wait for your person and must be the only change. When an admin has put updates under review, any change to a dated one waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		update_post_subprocessor_subprocessor_id_subprocessor_id_fk: 'subprocessors'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		kind: z.enum(UPDATE_KINDS),
		publishedAt: z.iso.datetime({ offset: true }).nullable(),
		// Left out, the links stay: a client from before directions does not know
		// the field.
		subprocessors: announcedField.optional()
	}),
	// What `subprocessors` replaced. Refused rather than ignored: the call
	// would be answered as done with the links it sets left as they were.
	replaced: { subprocessorIds: 'replaced by subprocessors, a list of { id, direction }' },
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
			.select({
				id: updatePostSubprocessor.subprocessorId,
				direction: updatePostSubprocessor.direction
			})
			.from(updatePostSubprocessor)
			.where(eq(updatePostSubprocessor.postId, input.id));
		// The name of every subprocessor either side names, for the sentence a
		// person confirms: an id means nothing to them.
		const ids = [
			...new Set([
				...links.map((link) => link.id),
				...(input.subprocessors ?? []).map((item) => item.id)
			])
		];
		const names =
			ids.length === 0
				? []
				: await ctx.db
						.select({ id: subprocessor.id, name: subprocessor.name })
						.from(subprocessor)
						.where(inArray(subprocessor.id, ids));
		return {
			...row,
			publishedAt: row.publishedAt?.toISOString() ?? null,
			// As comparable keys: what the rules below compare is the set of links
			// with their directions.
			subprocessors: announcedKeys(links),
			links,
			subprocessorNames: Object.fromEntries(names.map((item) => [item.id, item.name])),
			label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug)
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
			sameSet(comparable(input, current).subprocessors, current.subprocessors);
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
	//
	// The announced subprocessors are no visitor's to see: the portal prints no
	// link and the notice mail names none. They feed the console's notice
	// warnings only, so they are the agent's to set, like the slug, and wait
	// only under review.
	review: {
		type: 'updates',
		when: (input, current) =>
			current?.publishedAt != null &&
			changesOf(comparable(input, current), current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		const item = m.pending_item_update({ label }, { locale });
		const kind = KIND_WORD[input.kind]({}, { locale });
		if (current && sameInstant(input.publishedAt, current.publishedAt)) {
			if (input.kind === current.kind) {
				return reviewedChange(
					m.pending_item_update_dated({ label }, { locale }),
					[
						...changesOf(input, current, { slug: REVIEWED.slug }, [], locale),
						...(input.subprocessors
							? linkChanges(input.subprocessors, current.links, current.subprocessorNames, locale)
							: [])
					],
					locale
				);
			}
			return m.pending_update_kind(
				{ item, from: KIND_WORD[current.kind as UpdateKind]({}, { locale }), kind },
				{ locale }
			);
		}
		if (input.publishedAt === null) return m.pending_update_withdraw({ item }, { locale });
		if (current?.publishedAt) {
			return m.pending_update_move({ item, date: readable(input.publishedAt), kind }, { locale });
		}
		return m.pending_update_publish({ item, date: readable(input.publishedAt), kind }, { locale });
	},
	// An update's version moves with any edit, so a publish confirmed after the
	// post changed fails as stale rather than publishing what nobody read.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		const publishedAt = input.publishedAt === null ? null : new Date(input.publishedAt);
		await updateUpdate(ctx.db, input.id, { slug: input.slug, kind: input.kind, publishedAt });
		// The complete set every time, as the console submits it.
		if (input.subprocessors) {
			await setUpdateSubprocessors(ctx.db, input.id, input.subprocessors);
		}
		const shape = await adminShape(ctx.db, input.id);
		// The id list, not a count (backlog META-ID-LISTS): which subprocessors a
		// post named is what a customer asking about their own data wants.
		// `subprocessorIds` keeps its meaning from before directions (every one
		// named), and the removals are said beside it. The date is an ISO string,
		// as the console has always written it.
		const meta = {
			slug: input.slug,
			kind: input.kind,
			publishedAt: publishedAt?.toISOString() ?? null,
			subprocessorIds: shape.subprocessors.map((item) => item.id),
			removedSubprocessorIds: shape.subprocessors
				.filter((item) => item.direction === 'removed')
				.map((item) => item.id)
		};
		await recordEvent(ctx.db, {
			action: resolveMetaAction(
				'update',
				meta,
				(data) => data.publishedAt !== null && Date.parse(data.publishedAt) <= ctx.now.getTime()
			),
			...audited(ctx, input.id),
			meta: {
				...meta,
				name: auditName(shape.titles),
				...ctx.confirmation
			}
		});
		return shape;
	}
});

export const setUpdateTranslations = defineOperation({
	name: 'updates.set_translations',
	title: 'Set update translations',
	summary: `Write an update's title and body (both required) per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put updates under review, a change to a dated one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: updateAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: updatePost.slug,
				publishedAt: updatePost.publishedAt,
				updatedAt: updatePost.updatedAt
			})
			.from(updatePost)
			.where(eq(updatePost.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	// A dated update is published, or will be by itself with nobody asked again.
	review: { type: 'updates', when: (_input, current) => current?.publishedAt != null },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_update_dated({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updateUpdate(ctx.db, input.id, {});
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('update'),
			...audited(ctx, input.id),
			meta: { name: auditName(shape.titles), locales: [...values.keys()] }
		});
		return shape;
	}
});

export const deleteUpdateOp = defineOperation({
	name: 'updates.delete',
	title: 'Delete update',
	summary:
		'Delete an update and its translations. Deleting a published or scheduled one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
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
		if (!row) return null;
		return {
			...row,
			scheduled: row.publishedAt !== null && row.publishedAt > ctx.now,
			label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug)
		};
	},
	agent: (_input, current) => (current?.publishedAt ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{
				item: (current?.scheduled
					? m.pending_item_update_scheduled
					: m.pending_item_update_published)({ label: current?.label ?? input.id }, { locale })
			},
			{ locale }
		),
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		}
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await titlesOf(ctx.db, input.id));
		if (!(await deleteUpdate(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'update.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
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
