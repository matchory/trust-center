import { m } from '#lib/paraglide/messages.js';
import type { Locale, Word } from '../sentences';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	ANNOUNCED_CHANGES,
	UPDATE_KINDS,
	type AnnouncedChange,
	type UpdateKind
} from '../../../content-types';
import { recordEvent } from '../../audit';
import { auditName, resolveMetaAction } from '../../audit/naming';
import {
	createUpdate,
	deleteUpdate,
	getUpdateForAdmin,
	listUpdatesForAdmin,
	livePost,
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
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	ID_LIST_MAX,
	isReadable,
	keepsAll,
	lockCurrent,
	labelled,
	quoted,
	namesFromInput,
	namesOf,
	orNoText,
	pinUpdatedAt,
	readTranslationInput,
	reviewedChange,
	sameSet,
	translationsInput,
	withIsoUpdatedAt,
	type SettingOf,
	type TranslationValues
} from './shared';
import { deleteTranslationOperation, removalSummary } from './translation-removal';
import { setTranslationsOperation, translated } from './translation-write';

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

const updateInput = z.object({
	id: z.string().uuid(),
	expectedUpdatedAt,
	slug: slugField,
	kind: z.enum(UPDATE_KINDS),
	publishedAt: z.iso.datetime({ offset: true }).nullable(),
	subprocessors: announcedField
});
type Update = z.infer<typeof updateInput>;

const REVIEWED = {
	slug: m.pending_field_slug,
	subprocessors: m.pending_field_announced
} satisfies Record<SettingOf<Update, 'kind' | 'publishedAt'>, Word>;

async function writeTranslations(db: Db, id: string, values: TranslationValues) {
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

/** `subprocessorIds` names every one, removals included: its meaning in the log is permanent. */
function settingsMeta(shape: Awaited<ReturnType<typeof adminShape>>) {
	return {
		slug: shape.slug,
		kind: shape.kind,
		publishedAt: shape.publishedAt,
		subprocessorIds: shape.subprocessors.map((item) => item.id),
		removedSubprocessorIds: shape.subprocessors
			.filter((item) => item.direction === 'removed')
			.map((item) => item.id),
		name: auditName(shape.titles)
	};
}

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

function utcMinute(iso: string): string {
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
	input: updateInput,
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
		const titles = await titlesOf(ctx.db, input.id);
		return {
			...row,
			publishedAt: row.publishedAt?.toISOString() ?? null,
			subprocessors: announcedKeys(links),
			links,
			subprocessorNames: Object.fromEntries(names.map((item) => [item.id, item.name])),
			readable: isReadable(titles),
			label: labelled(titles, row.slug)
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
		const label = current?.label(locale) ?? input.slug;
		const item = m.pending_item_update({ label }, { locale });
		const kind = KIND_WORD[input.kind]({}, { locale });
		const announced = (change: string) =>
			orNoText(change, current?.readable ?? true, locale, m.pending_update_no_text);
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
			return announced(
				m.pending_update_kind(
					{ item, from: KIND_WORD[current.kind as UpdateKind]({}, { locale }), kind },
					{ locale }
				)
			);
		}
		if (input.publishedAt === null) return m.pending_update_withdraw({ item }, { locale });
		if (current?.publishedAt) {
			return announced(
				m.pending_update_move({ item, date: utcMinute(input.publishedAt), kind }, { locale })
			);
		}
		return announced(
			m.pending_update_publish({ item, date: utcMinute(input.publishedAt), kind }, { locale })
		);
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await lockCurrent(ctx.db, updatePost, input.id, input.expectedUpdatedAt);
		const publishedAt = input.publishedAt === null ? null : new Date(input.publishedAt);
		const settings = { slug: input.slug, kind: input.kind, publishedAt } satisfies Record<
			SettingOf<Update, 'subprocessors'>,
			unknown
		>;
		const announced = announcedKeys((await adminShape(ctx.db, input.id)).subprocessors);
		if (keepsAll(settings, row) && sameSet(announcedKeys(input.subprocessors), announced)) {
			return adminShape(ctx.db, input.id);
		}
		await updateUpdate(ctx.db, input.id, settings);
		await setUpdateSubprocessors(ctx.db, input.id, input.subprocessors);
		const shape = await adminShape(ctx.db, input.id);
		const isLive = (date: Date | null) => date !== null && date <= ctx.now;
		await recordEvent(ctx.db, {
			action: resolveMetaAction('update', isLive(row.publishedAt), isLive(publishedAt)),
			...audited(ctx, input.id),
			meta: settingsMeta(shape)
		});
		return shape;
	}
});

/**
 * A scheduled update goes live without a save. The log itself says which one has not been recorded:
 * the last thing it holds of the update is no publish.
 */
export async function recordDueUpdates(db: Db): Promise<void> {
	await db.transaction(async (tx) => {
		const due = await tx
			.select({ id: updatePost.id })
			.from(updatePost)
			.where(
				and(
					livePost(),
					sql`(
						SELECT e.action FROM audit_event e
						WHERE e.subject_type = 'update_post' AND e.subject_id = ${updatePost.id}::text
						  AND e.action IN ('update.published', 'update.withdrawn')
						ORDER BY e.seq DESC
						LIMIT 1
					) IS DISTINCT FROM 'update.published'`
				)
			)
			.orderBy(asc(updatePost.publishedAt))
			.for('update', { skipLocked: true });
		for (const { id } of due) {
			await recordEvent(tx, {
				action: 'update.published',
				actor: { type: 'system', id: null },
				subjectType: 'update_post',
				subjectId: id,
				meta: settingsMeta(await adminShape(tx, id))
			});
		}
	});
}

const TEXTS = translated({
	...TRANSLATED,
	role: 'approver',
	action: 'update',
	subjectType: 'update_post',
	output: updateAdmin,
	published: (_ctx, row) => row.publishedAt !== null,
	label: async (ctx, row) => labelled(await titlesOf(ctx.db, row.id), row.slug),
	item: m.pending_item_update_dated,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	touch: (db, id) => updateUpdate(db, id, {}),
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const setUpdateTranslations = setTranslationsOperation({
	...TEXTS,
	name: 'updates.set_translations',
	title: 'Set update translations',
	summary: `Write an update's title and body (both required) per locale. A locale left out is unchanged. ${notRemovable('updates')} On a dated update, a text in a language whose readers have none yet waits for your person, as it makes the update appear and may email subscribers, and it must be the only text the call changes. When an admin has put updates under review, a change to a dated one waits for your person.`,
	review: 'updates',
	firstText: {
		shows: (row) => row.publishedAt !== null,
		sentence: ({ row, now, ...current }, words, locale) => {
			const label = current.label(locale);
			const publishedAt = row.publishedAt!;
			const kind = KIND_WORD[row.kind as UpdateKind]({}, { locale });
			return publishedAt > now
				? m.pending_update_text_scheduled(
						{
							...words,
							kind,
							item: m.pending_item_update_scheduled({ label }, { locale }),
							date: utcMinute(publishedAt.toISOString())
						},
						{ locale }
					)
				: m.pending_update_text_published(
						{ ...words, kind, item: m.pending_item_update_published({ label }, { locale }) },
						{ locale }
					);
		}
	},
	write: writeTranslations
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
			label: labelled(await titlesOf(ctx.db, input.id), row.slug)
		};
	},
	agent: (_input, current) => (current?.publishedAt ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{
				item: (current?.scheduled
					? m.pending_item_update_scheduled
					: m.pending_item_update_published)(
					{ label: current?.label(locale) ?? input.id },
					{ locale }
				)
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
			meta: name ? { name } : undefined
		});
		return { deleted: true as const };
	}
});

export const deleteUpdateTranslationOp = deleteTranslationOperation({
	...TEXTS,
	name: 'updates.delete_translation',
	title: 'Remove update translation',
	summary: removalSummary("an update's title and body", 'On a dated update it')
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
