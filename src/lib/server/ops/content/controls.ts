import { m } from '#lib/paraglide/messages.js';
import type { Word } from '../sentences';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { CONTROL_STATUSES, isShownControlStatus, type ControlStatus } from '../../../content-types';
import { resolveMetaAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import { getConfig } from '../../config';
import {
	createControl,
	deleteControl,
	getControlForAdmin,
	listControlsForAdmin,
	reorderControls,
	setControlEvidence,
	setControlTranslation,
	updateControl,
	touchControl
} from '../../content/controls';
import type { Db } from '../../db';
import {
	control,
	controlEvidence,
	controlGroup,
	controlGroupTranslation,
	controlTranslation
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
	FIRST_TEXT_WAITS,
	isReadable,
	keepsAll,
	changesReaders,
	MOVE_ALONE,
	movedReaders,
	moveSentence,
	orNoText,
	idListField,
	orderInput,
	lockCurrent,
	movesPublished,
	named,
	namedRows,
	namesFromInput,
	namesOf,
	pinOrder,
	pinUpdatedAt,
	readTranslationInput,
	reviewedChange,
	requireOrder,
	sameOrder,
	sameSet,
	translationsInput,
	listed,
	reviewInput,
	reviewOutput,
	reviewWords,
	withIsoDates,
	type TranslationValues
} from './shared';
import { markReviewedOperation } from './review-mark';
import { deleteTranslationOperation, removalSummary } from './translation-removal';
import { setTranslationsOperation, translated } from './translation-write';

const controlAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	groupId: z.string(),
	status: z.enum(CONTROL_STATUSES),
	published: z.boolean(),
	position: z.number(),
	translations: z.array(
		z.object({ locale: z.string(), title: z.string(), description: z.string().nullable() })
	),
	titles: z.record(z.string(), z.string()),
	evidenceDocumentIds: z.array(z.string()),
	...reviewOutput,
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

async function adminShape(db: Db, id: string) {
	const row = await getControlForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withIsoDates(row);
}

const titlesOf = (db: Db, id: string) =>
	namesOf(db, controlTranslation.controlId, controlTranslation.title, id);

const TRANSLATED = {
	table: control,
	owner: controlTranslation.controlId,
	required: ['title'],
	optional: ['description']
} as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	groupId: m.pending_field_group,
	status: m.pending_field_status,
	evidence: m.pending_field_evidence
} as const;
const DESCRIBED = { ...REVIEWED, ...reviewWords } as const;
const STATUS_WORD: Record<ControlStatus, Word> = {
	implemented: m.pending_control_implemented,
	in_progress: m.pending_control_in_progress,
	planned: m.pending_control_planned,
	not_applicable: m.pending_control_not_applicable
};
const DESCRIBED_IDS = ['groupId', 'evidence', 'ownerStaffId'] as const;

async function writeTranslations(db: Db, id: string, values: TranslationValues) {
	for (const [locale, entry] of values) {
		await setControlTranslation(db, id, locale, {
			title: entry.title!,
			description: entry.description ?? null
		});
	}
}

const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'control',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

export const listControls = defineOperation({
	name: 'controls.list',
	title: 'List controls',
	summary: 'List every control, published or not, with its translations and evidence.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(controlAdmin),
	run: async (ctx) => (await listControlsForAdmin(ctx.db)).map(withIsoDates)
});

export const getControl = defineOperation({
	name: 'controls.get',
	title: 'Get control',
	summary: 'Read one control, including the updatedAt an update must send back.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: controlAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createControlOp = defineOperation({
	name: 'controls.create',
	title: 'Create control',
	summary:
		'Create an unpublished control in a group, with its title (and description) per locale. Without a slug, one is made from the title in the default locale.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	foreignKeyFields: { control_group_id_control_group_id_fk: 'groupId' },
	input: z.object({
		slug: slugField.optional(),
		groupId: z.string().uuid(),
		status: z.enum(CONTROL_STATUSES).default('planned'),
		translations: translationsInput.optional()
	}),
	output: controlAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const titles = namesFromInput(values, 'title');
		const name = auditName(titles);
		const slug = await createSlug(ctx.db, control.slug, input.slug, name);
		const id = await createControl(ctx.db, {
			slug,
			groupId: input.groupId,
			status: input.status
		});
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'control.created',
			...audited(ctx, id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

async function evidenceOf(db: Db, id: string): Promise<string[]> {
	const rows = await db
		.select({ documentId: controlEvidence.documentId })
		.from(controlEvidence)
		.where(eq(controlEvidence.controlId, id));
	return rows.map((row) => row.documentId);
}

const groupNames = (db: Db, groupId: string) =>
	namesOf(db, controlGroupTranslation.groupId, controlGroupTranslation.name, groupId);

/**
 * The group before the control, as `controls.reorder` locks them. The key share holds off a removal
 * of the group's name, and is taken here because a publish without a move takes none of its own.
 */
async function lockForUpdate(
	db: Db,
	input: { id: string; expectedUpdatedAt: string; groupId: string; published: boolean }
) {
	const [group] = await db
		.select({ slug: controlGroup.slug })
		.from(controlGroup)
		.where(eq(controlGroup.id, input.groupId))
		.for('key share');
	const row = await lockCurrent(db, control, input.id, input.expectedUpdatedAt);
	const target = group && { ...group, names: await groupNames(db, input.groupId) };
	const arriving = input.published && !(row.published && row.groupId === input.groupId);
	const { defaultLocale } = getConfig();
	if (target && arriving && !(defaultLocale in target.names)) {
		throw new OpError('precondition', {
			field: 'groupId',
			detail: `the group has no name in the default locale (${defaultLocale}), without which the portal cannot show its controls; give it one with control_groups.update first`
		});
	}
	return { row, target };
}

const isLive = (row: { published: boolean; status: string }) =>
	row.published && isShownControlStatus(row.status);

export const updateControlOp = defineOperation({
	name: 'controls.update',
	title: 'Update control',
	summary:
		"Change a control's slug, group, status, published flag, evidence (the complete set of document ids), owner (the staff member reminded when its review is due, null for nobody) and review interval in days (null for no regular review). One moved to another group goes last there; the order is controls.reorder's. A published control needs a group with a name in the default locale: publishing one in a group without it, or moving a published one there, is refused. Publishing, withdrawing, a status that shows or hides a published control, and a move of one between groups whose names are readable in different languages each wait for your person and must be the only change. When an admin has put controls under review, any change to a published one but its owner and review interval waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		control_group_id_control_group_id_fk: 'groupId',
		control_evidence_document_id_document_id_fk: 'evidence',
		control_owner_staff_id_staff_user_id_fk: 'ownerStaffId'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		groupId: z.string().uuid(),
		status: z.enum(CONTROL_STATUSES),
		published: z.boolean(),
		evidence: idListField,
		...reviewInput
	}),
	output: controlAdmin,
	// A status crossing `shownControl`'s line shows or withdraws the control as the flag does.
	current: async (ctx, input) => {
		const { row, target } = await lockForUpdate(ctx.db, input);
		const evidence = await evidenceOf(ctx.db, input.id);
		const titles = await titlesOf(ctx.db, input.id);
		return {
			...row,
			target,
			moved: movedReaders(
				isLive(row) ? titles : {},
				await groupNames(ctx.db, row.groupId),
				target?.names
			),
			evidence,
			readable: isReadable(titles),
			label: named(titles, ctx.locale, row.slug)
		};
	},
	agent: (input, current) => {
		const publishing = input.published !== current.published;
		const crossing =
			current.published &&
			isShownControlStatus(input.status) !== isShownControlStatus(current.status);
		const moves = changesReaders(current.moved);
		if (!publishing && !crossing && !moves) return 'allowed';
		const field = publishing ? 'published' : crossing ? 'status' : 'groupId';
		const sameEvidence = sameSet(input.evidence, current.evidence);
		const nothingElse =
			input.slug === current.slug &&
			(field === 'groupId' || input.groupId === current.groupId) &&
			(field === 'status' || input.status === current.status) &&
			input.ownerStaffId === current.ownerStaffId &&
			input.reviewIntervalDays === current.reviewIntervalDays &&
			sameEvidence;
		if (!nothingElse) {
			throw new OpError('invalid', {
				field,
				detail: {
					published:
						'publishing or withdrawing must change nothing else; save the other changes first, then ask for the publish alone',
					status:
						'a status that shows or hides a published control must change nothing else; save the other changes first, then ask for the status alone',
					groupId: MOVE_ALONE
				}[field]
			});
		}
		return 'confirm';
	},
	review: {
		type: 'controls',
		when: (input, current) => current.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const { label } = current;
		if (input.published !== current.published) {
			const item = m.pending_item_control({ label }, { locale });
			return input.published
				? orNoText(m.pending_publish({ item }, { locale }), current.readable, locale)
				: m.pending_withdraw({ item }, { locale });
		}
		const item = m.pending_item_control_published({ label }, { locale });
		if (changesReaders(current.moved)) {
			const { names, slug } = current.target!;
			return moveSentence(item, named(names, locale, slug), current.moved, locale);
		}
		if (isShownControlStatus(input.status) === isShownControlStatus(current.status)) {
			return reviewedChange(
				item,
				changesOf(input, current, DESCRIBED, DESCRIBED_IDS, locale, { status: STATUS_WORD }),
				locale
			);
		}
		const status = STATUS_WORD[input.status]({}, { locale });
		return isShownControlStatus(input.status)
			? orNoText(m.pending_control_show({ item, status }, { locale }), current.readable, locale)
			: m.pending_control_hide({ item, status }, { locale });
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const { row } = await lockForUpdate(ctx.db, input);
		const { id, evidence } = input;
		const meta = {
			slug: input.slug,
			groupId: input.groupId,
			status: input.status,
			published: input.published,
			ownerStaffId: input.ownerStaffId,
			reviewIntervalDays: input.reviewIntervalDays
		};
		if (keepsAll(meta, row) && sameSet(evidence, await evidenceOf(ctx.db, id))) {
			return adminShape(ctx.db, id);
		}
		await updateControl(ctx.db, id, meta);
		await setControlEvidence(ctx.db, id, evidence);
		const shape = await adminShape(ctx.db, id);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('control', isLive(row), isLive(meta)),
			...audited(ctx, id),
			meta: {
				...meta,
				name: auditName(shape.titles),
				evidenceIds: evidence
			}
		});
		return shape;
	}
});

const TEXTS = translated({
	...TRANSLATED,
	role: 'approver',
	action: 'control',
	subjectType: 'control',
	output: controlAdmin,
	published: (_ctx, row) => row.published,
	label: async (ctx, row) => named(await titlesOf(ctx.db, row.id), ctx.locale, row.slug),
	item: m.pending_item_control_published,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	touch: touchControl,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const setControlTranslations = setTranslationsOperation({
	...TEXTS,
	name: 'controls.set_translations',
	title: 'Set control translations',
	summary: `Write a control's title (required) and description (optional) per locale. A locale left out is unchanged, and so is an optional text; one sent empty is removed. ${notRemovable('controls')} ${FIRST_TEXT_WAITS} When an admin has put controls under review, a change to a published one waits for your person.`,
	review: 'controls',
	firstText: { shows: (row) => row.published && isShownControlStatus(row.status) },
	write: writeTranslations
});

export const deleteControlOp = defineOperation({
	name: 'controls.delete',
	title: 'Delete control',
	summary:
		'Delete a control and its translations and evidence links. Deleting a published one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: control.slug, published: control.published, updatedAt: control.updatedAt })
			.from(control)
			.where(eq(control.id, input.id))
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{ item: m.pending_item_control_published({ label: current?.label ?? input.id }, { locale }) },
			{ locale }
		),
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, control, input.id, input.expectedUpdatedAt);
		}
		const name = auditName(await titlesOf(ctx.db, input.id));
		if (!(await deleteControl(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'control.deleted',
			...audited(ctx, input.id),
			meta: name ? { name } : undefined
		});
		return { deleted: true as const };
	}
});

const EVERY_CONTROL = 'ids must name every control of the group, each once';

/**
 * Serialises reorders with each other and with a control created in or moved into the group,
 * whose foreign-key check takes a share lock on this row.
 */
async function lockGroup(db: Db, groupId: string) {
	const [group] = await db
		.select({ slug: controlGroup.slug })
		.from(controlGroup)
		.where(eq(controlGroup.id, groupId))
		.for('update');
	return group;
}

/** `no key update`: a write that only refers to a control must not wait for its row, or deadlock. */
const members = (db: Db, groupId: string) =>
	db
		.select({ id: control.id, slug: control.slug, published: control.published })
		.from(control)
		.where(eq(control.groupId, groupId))
		.orderBy(asc(control.position), asc(control.slug))
		.for('no key update');

export const reorderControlsOp = defineOperation({
	name: 'controls.reorder',
	title: 'Reorder controls',
	summary:
		"Set the order of a group's controls: ids is every control of the group, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put controls under review, an order that moves a published control waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	agent: 'allowed',
	input: z.object({ groupId: z.string().uuid(), ...orderInput }),
	output: z.array(controlAdmin),
	current: async (ctx, input) => {
		const group = await lockGroup(ctx.db, input.groupId);
		if (!group) return null;
		const rows = await members(ctx.db, input.groupId);
		const names = await groupNames(ctx.db, input.groupId);
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			label: named(names, ctx.locale, group.slug),
			labels: await namedRows(
				ctx.db,
				controlTranslation.controlId,
				controlTranslation.title,
				rows,
				ctx.locale
			)
		};
	},
	review: { type: 'controls', when: movesPublished },
	describe: (input, current, locale) =>
		m.pending_reorder_controls(
			{
				label: current?.label ?? m.pending_unknown({}, { locale }),
				list: listed(input.ids, current?.labels, locale)
			},
			{ locale }
		),
	pin: pinOrder(EVERY_CONTROL),
	run: async (ctx, input) => {
		if (!(await lockGroup(ctx.db, input.groupId))) throw new OpError('not_found');
		const order = (await members(ctx.db, input.groupId)).map((row) => row.id);
		requireOrder(input, order, EVERY_CONTROL);
		if (!sameOrder(input.ids, order)) {
			await reorderControls(ctx.db, input.groupId, input.ids);
			const names = await groupNames(ctx.db, input.groupId);
			await recordEvent(ctx.db, {
				action: 'control.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'control_group',
				subjectId: input.groupId,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { name: auditName(names), ids: input.ids }
			});
		}
		return (await listControlsForAdmin(ctx.db, { groupId: input.groupId })).map(withIsoDates);
	}
});

export const deleteControlTranslationOp = deleteTranslationOperation({
	...TEXTS,
	name: 'controls.delete_translation',
	title: 'Remove control translation',
	summary: removalSummary("a control's title and description", 'On a published control it')
});

export const markControlReviewed = markReviewedOperation({
	name: 'controls.mark_reviewed',
	noun: 'control',
	table: control,
	subjectType: 'control',
	output: controlAdmin,
	label: async (ctx, row) => named(await titlesOf(ctx.db, row.id), ctx.locale, row.slug),
	item: m.pending_item_control,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	mark: updateControl,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const CONTROL_OPERATIONS = [
	markControlReviewed,
	listControls,
	getControl,
	createControlOp,
	updateControlOp,
	reorderControlsOp,
	setControlTranslations,
	deleteControlTranslationOp,
	deleteControlOp
];
