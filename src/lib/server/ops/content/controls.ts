import { m } from '#lib/paraglide/messages.js';
import type { Word } from '../sentences';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
	CONTROL_STATUSES,
	SHOWN_CONTROL_STATUSES,
	type ControlStatus
} from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createControl,
	deleteControl,
	getControlForAdmin,
	listControlsForAdmin,
	reorderControls,
	setControlEvidence,
	setControlTranslation,
	updateControl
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
	NOT_REMOVABLE,
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	idListField,
	orderListField,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	requireEvery,
	sameMembers,
	sameOrder,
	sameSet,
	translationsInput,
	withIsoUpdatedAt,
	listed
} from './shared';

/**
 * The controls editor's actions as operations (operations spec §Operations),
 * one to one with `admin/controls/*`, so their audit events are the console's
 * events. Every content section is open to approvers, so every operation here
 * needs `approver`.
 */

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
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

async function adminShape(db: Db, id: string) {
	const row = await getControlForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withIsoUpdatedAt(row);
}

/** `shownControl()`'s status clause, over a value rather than a column. */
const shownStatus = (status: string) =>
	(SHOWN_CONTROL_STATUSES as readonly string[]).includes(status);

/** A control's title per locale: the name a person reads it by. */
const titlesOf = (db: Db, id: string) =>
	namesOf(db, controlTranslation.controlId, controlTranslation.title, id);

const TRANSLATED = {
	table: control,
	owner: controlTranslation.controlId,
	required: ['title'],
	optional: ['description']
} as const;

/** What `controls.update` names when it waits under review; the flag has its own rule. */
const REVIEWED = {
	slug: m.pending_field_slug,
	groupId: m.pending_field_group,
	status: m.pending_field_status,
	evidence: m.pending_field_evidence
} as const;
/** A status in a pending action's sentence. */
const STATUS_WORD: Record<ControlStatus, Word> = {
	implemented: m.pending_control_implemented,
	in_progress: m.pending_control_in_progress,
	planned: m.pending_control_planned,
	not_applicable: m.pending_control_not_applicable
};
const REVIEWED_IDS = ['groupId', 'evidence'] as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setControlTranslation(db, id, locale, {
			title: entry.title!,
			description: entry.description ?? null
		});
	}
}

/** The audit fields every event of an operation carries besides its meta. */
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
	run: async (ctx) => (await listControlsForAdmin(ctx.db)).map(withIsoUpdatedAt)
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
	// A new control is never public (the console's create form has no
	// published flag), so creating one needs nobody's confirmation.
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

export const updateControlOp = defineOperation({
	name: 'controls.update',
	title: 'Update control',
	summary:
		"Change a control's slug, group, status, published flag and evidence (the complete set of document ids). One moved to another group goes last there; the order is controls.reorder's. Publishing, withdrawing, and a status that shows or hides a published control each wait for your person and must be the only change. When an admin has put controls under review, any change to a published one waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		control_group_id_control_group_id_fk: 'groupId',
		control_evidence_document_id_document_id_fk: 'evidence'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		groupId: z.string().uuid(),
		status: z.enum(CONTROL_STATUSES),
		published: z.boolean(),
		evidence: idListField
	}),
	output: controlAdmin,
	// Publishing or withdrawing is a person's decision (spec §Agent modes), and
	// what they confirm must be exactly what the description says: a publish
	// that also rewrites the control is refused, so the agent makes its other
	// changes first (they need nobody) and asks for the publish alone. The
	// portal shows a control that is published and in a shown status
	// (`shownControl`), so on a published control a status crossing that line
	// withdraws or shows it as the flag does, and is decided the same way.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: control.slug,
				groupId: control.groupId,
				status: control.status,
				published: control.published,
				updatedAt: control.updatedAt
			})
			.from(control)
			.where(eq(control.id, input.id));
		if (!row) return null;
		const evidence = await ctx.db
			.select({ documentId: controlEvidence.documentId })
			.from(controlEvidence)
			.where(eq(controlEvidence.controlId, input.id));
		const titles = await titlesOf(ctx.db, input.id);
		return {
			...row,
			evidence: evidence.map((item) => item.documentId),
			label: named(titles, ctx.locale, row.slug)
		};
	},
	agent: (input, current) => {
		if (!current) return 'allowed';
		const publishing = input.published !== current.published;
		const crossing = current.published && shownStatus(input.status) !== shownStatus(current.status);
		if (!publishing && !crossing) return 'allowed';
		const sameEvidence = sameSet(input.evidence, current.evidence);
		const nothingElse =
			input.slug === current.slug &&
			input.groupId === current.groupId &&
			(!publishing || input.status === current.status) &&
			sameEvidence;
		if (!nothingElse) {
			throw new OpError('invalid', {
				field: publishing ? 'published' : 'status',
				detail: publishing
					? 'publishing or withdrawing must change nothing else; save the other changes first, then ask for the publish alone'
					: 'a status that shows or hides a published control must change nothing else; save the other changes first, then ask for the status alone'
			});
		}
		return 'confirm';
	},
	review: {
		type: 'controls',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		if (!current || input.published !== current.published) {
			return (input.published ? m.pending_publish : m.pending_withdraw)(
				{ item: m.pending_item_control({ label }, { locale }) },
				{ locale }
			);
		}
		const item = m.pending_item_control_published({ label }, { locale });
		if (shownStatus(input.status) === shownStatus(current.status)) {
			return reviewedChange(
				item,
				changesOf(input, current, REVIEWED, REVIEWED_IDS, locale, { status: STATUS_WORD }),
				locale
			);
		}
		return (shownStatus(input.status) ? m.pending_control_show : m.pending_control_hide)(
			{ item, status: STATUS_WORD[input.status]({}, { locale }) },
			{ locale }
		);
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, control, input.id, input.expectedUpdatedAt);
		const { id, evidence } = input;
		const meta = {
			slug: input.slug,
			groupId: input.groupId,
			status: input.status,
			published: input.published
		};
		await updateControl(ctx.db, id, meta);
		// The complete set every time, as the console submits it.
		await setControlEvidence(ctx.db, id, evidence);
		const shape = await adminShape(ctx.db, id);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('control', meta, (data) => data.published),
			...audited(ctx, id),
			meta: {
				...meta,
				name: auditName(shape.titles),
				evidenceIds: evidence,
				...ctx.confirmation
			}
		});
		return shape;
	}
});

export const setControlTranslations = defineOperation({
	name: 'controls.set_translations',
	title: 'Set control translations',
	summary: `Write a control's title (required) and description per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put controls under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: controlAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: control.slug, published: control.published, updatedAt: control.updatedAt })
			.from(control)
			.where(eq(control.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	review: { type: 'controls', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_control_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updateControl(ctx.db, input.id, {});
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('control'),
			...audited(ctx, input.id),
			meta: { name: auditName(shape.titles), locales: [...values.keys()] }
		});
		return shape;
	}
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
	// Deleting a published control takes it off the portal: a change of what
	// visitors see, which is the person's to confirm, as a withdrawal is.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: control.slug, published: control.published, updatedAt: control.updatedAt })
			.from(control)
			.where(eq(control.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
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
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await titlesOf(ctx.db, input.id));
		if (!(await deleteControl(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'control.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const EVERY_CONTROL = 'ids must name every control of the group, each once';

/**
 * Locks the group's row. A control inserted into the group or moved into it
 * checks its foreign key with a share lock on this row, so holding it
 * serialises those against a reorder, and two reorders of one group.
 */
async function lockGroup(db: Db, groupId: string) {
	const [group] = await db
		.select({ slug: controlGroup.slug })
		.from(controlGroup)
		.where(eq(controlGroup.id, groupId))
		.for('update');
	return group;
}

/**
 * The group's controls in the order the console and the portal show (position,
 * then slug), locked so none moves out of the group or is deleted under the call.
 */
const members = (db: Db, groupId: string) =>
	db
		.select({ id: control.id, slug: control.slug, published: control.published })
		.from(control)
		.where(eq(control.groupId, groupId))
		.orderBy(asc(control.position), asc(control.slug))
		.for('update');

export const reorderControlsOp = defineOperation({
	name: 'controls.reorder',
	title: 'Reorder controls',
	summary:
		"Set the order of a group's controls: ids is every control of the group, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put controls under review, an order that moves a published control waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	// Order changes no control's text, status or visibility, so it is the
	// agent's to set; only under review does moving a published one wait.
	agent: 'allowed',
	input: z.object({
		groupId: z.string().uuid(),
		ids: orderListField,
		// The order the caller last read, as `expectedUpdatedAt` is a row's
		// version. The console posts the order its list loaded, and a pending
		// reorder carries the one it was described from; optional for a caller
		// that means to set the order whatever it now is.
		expectedOrder: orderListField.optional()
	}),
	output: z.array(controlAdmin),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx, input) => {
		const group = await lockGroup(ctx.db, input.groupId);
		if (!group) return null;
		const rows = await members(ctx.db, input.groupId);
		const ids = rows.map((row) => row.id);
		const titles =
			ids.length === 0
				? []
				: await ctx.db
						.select({
							id: controlTranslation.controlId,
							locale: controlTranslation.locale,
							title: controlTranslation.title
						})
						.from(controlTranslation)
						.where(inArray(controlTranslation.controlId, ids));
		const names = await namesOf(
			ctx.db,
			controlGroupTranslation.groupId,
			controlGroupTranslation.name,
			input.groupId
		);
		return {
			order: ids,
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			label: named(names, ctx.locale, group.slug),
			labels: new Map(
				rows.map((row) => [
					row.id,
					named(
						Object.fromEntries(
							titles.filter((title) => title.id === row.id).map((t) => [t.locale, t.title])
						),
						ctx.locale,
						row.slug
					)
				])
			)
		};
	},
	// A list that does not name the group's controls is refused by `run`, not
	// queued for a person to confirm something that cannot apply.
	review: {
		type: 'controls',
		when: (input, current) =>
			!!current &&
			sameMembers(input.ids, current.order) &&
			input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id)
	},
	// `pin` has refused any id the group does not hold, so every one has a name.
	describe: (input, current, locale) =>
		m.pending_reorder_controls(
			{
				label: current?.label ?? m.pending_unknown({}, { locale }),
				list: listed(input.ids, current?.labels, locale)
			},
			{ locale }
		),
	// A waiting reorder is pinned to the order it was described from, so
	// confirming it after somebody reordered the group fails rather than undoing
	// their order. An order the agent sent must be that one: a stale one is a
	// conflict at once, not a request that fails later (as `pinUpdatedAt`).
	pin: (input, current) => {
		if (!current) return input;
		if (input.expectedOrder && !sameOrder(input.expectedOrder, current.order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, current.order, 'ids', EVERY_CONTROL);
		return { ...input, expectedOrder: current.order };
	},
	run: async (ctx, input) => {
		// Held to the commit, so two reorders of a group run one after the other.
		if (!(await lockGroup(ctx.db, input.groupId))) throw new OpError('not_found');
		const order = (await members(ctx.db, input.groupId)).map((row) => row.id);
		if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, order, 'ids', EVERY_CONTROL);
		// The order that stands: nothing is written, and above all no event.
		if (!sameOrder(input.ids, order)) {
			await reorderControls(ctx.db, input.groupId, input.ids);
			const names = await namesOf(
				ctx.db,
				controlGroupTranslation.groupId,
				controlGroupTranslation.name,
				input.groupId
			);
			await recordEvent(ctx.db, {
				action: 'control.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'control_group',
				subjectId: input.groupId,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { name: auditName(names), ids: input.ids, ...ctx.confirmation }
			});
		}
		return (await listControlsForAdmin(ctx.db))
			.filter((row) => row.groupId === input.groupId)
			.map(withIsoUpdatedAt);
	}
});

export const CONTROL_OPERATIONS = [
	listControls,
	getControl,
	createControlOp,
	updateControlOp,
	reorderControlsOp,
	setControlTranslations,
	deleteControlOp
];
