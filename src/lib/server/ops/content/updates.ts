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
	notRemovable,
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
import { deleteTranslationOperation, removalSummary } from './translation-removal';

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

const announcedField = z
	.array(z.object({ id: z.string().uuid(), direction: z.enum(ANNOUNCED_CHANGES) }))
	.max(ID_LIST_MAX)
	.refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
		message: 'a subprocessor is named once, with one direction'
	});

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

const titlesOf = (db: Db, id: string) =>
	namesOf(db, updatePostTranslation.postId, updatePostTranslation.title, id);

const TRANSLATED = {
	table: updatePost,
	owner: updatePostTranslation.postId,
	required: ['title', 'body']
} as const;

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

/** `update_post`, although the action reads `update.*`: existing audit rows carry it. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'update_post',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

const comparable = <I extends { subprocessors: { id: string; direction: string }[] }>(
	input: I
) => ({ ...input, subprocessors: announcedKeys(input.subprocessors) });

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

const sameInstant = (a: string | null, b: string | null) =>
	a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

const KIND_WORD: Record<UpdateKind, Word> = {
	document: m.pending_kind_document,
	subprocessor: m.pending_kind_subprocessor,
	certification: m.pending_kind_certification,
	advisory: m.pending_kind_advisory
};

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
		"Change an update's slug, kind, publication date (ISO 8601 with offset, null for a draft) and announced subprocessors: the complete set, each with the change the update announces (added or removed), which is what the subprocessor list's notice warnings read. Setting, moving or clearing the publication date, and changing the kind of a dated update, each wait for your person and must be the only change. When an admin has put updates under review, any change to a dated one waits.",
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
		subprocessors: announcedField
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
			.for('update');
		if (!row) return null;
		const links = await ctx.db
			.select({
				id: updatePostSubprocessor.subprocessorId,
				direction: updatePostSubprocessor.direction
			})
			.from(updatePostSubprocessor)
			.where(eq(updatePostSubprocessor.postId, input.id));
		const ids = [
			...new Set([...links.map((link) => link.id), ...input.subprocessors.map((item) => item.id)])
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
			subprocessors: announcedKeys(links),
			links,
			subprocessorNames: Object.fromEntries(names.map((item) => [item.id, item.name])),
			label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug)
		};
	},
	// A future date publishes by itself later, and a new kind on a dated post can mail new subscribers.
	agent: (input, current) => {
		if (!current) return 'allowed';
		const dating = !sameInstant(input.publishedAt, current.publishedAt);
		const rekinding = current.publishedAt !== null && input.kind !== current.kind;
		if (!dating && !rekinding) return 'allowed';
		const nothingElse =
			input.slug === current.slug &&
			(!dating || input.kind === current.kind) &&
			sameSet(comparable(input).subprocessors, current.subprocessors);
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
	// The announced subprocessors feed only the console's warnings, so an agent may set them.
	review: {
		type: 'updates',
		when: (input, current) =>
			current?.publishedAt != null && changesOf(comparable(input), current, REVIEWED).length > 0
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
						...linkChanges(input.subprocessors, current.links, current.subprocessorNames, locale)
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
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		const publishedAt = input.publishedAt === null ? null : new Date(input.publishedAt);
		await updateUpdate(ctx.db, input.id, { slug: input.slug, kind: input.kind, publishedAt });
		await setUpdateSubprocessors(ctx.db, input.id, input.subprocessors);
		const shape = await adminShape(ctx.db, input.id);
		// `subprocessorIds` names every one, removals included: its meaning in the log is permanent.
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
	summary: `Write an update's title and body (both required) per locale. A locale left out is unchanged. ${notRemovable('updates')} When an admin has put updates under review, a change to a dated one waits for your person.`,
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
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: updatePost.slug,
				publishedAt: updatePost.publishedAt,
				updatedAt: updatePost.updatedAt
			})
			.from(updatePost)
			.where(eq(updatePost.id, input.id))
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
		const name = auditName(await titlesOf(ctx.db, input.id));
		if (!(await deleteUpdate(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'update.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

export const deleteUpdateTranslationOp = deleteTranslationOperation({
	name: 'updates.delete_translation',
	title: 'Remove update translation',
	summary: removalSummary("an update's title and body", 'On a dated update it'),
	role: 'approver',
	table: updatePost,
	owner: updatePostTranslation.postId,
	action: 'update',
	subjectType: 'update_post',
	output: updateAdmin,
	published: (_ctx, row) => row.publishedAt !== null,
	label: async (ctx, row) => named(await titlesOf(ctx.db, row.id), ctx.locale, row.slug),
	item: m.pending_item_update_dated,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	touch: (db, id) => updateUpdate(db, id, {}),
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const UPDATE_OPERATIONS = [
	listUpdates,
	getUpdate,
	createUpdateOp,
	updateUpdateOp,
	setUpdateTranslations,
	deleteUpdateTranslationOp,
	deleteUpdateOp
];
