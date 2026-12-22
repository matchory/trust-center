import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { CONTROL_STATUSES, SHOWN_CONTROL_STATUSES } from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createControl,
	deleteControl,
	getControlForAdmin,
	listControlsForAdmin,
	setControlEvidence,
	setControlTranslation,
	updateControl
} from '../../content/controls';
import type { Db } from '../../db';
import { control, controlEvidence, controlTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	idListField,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	pinUpdatedAt,
	positionField,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	sameSet,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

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

const shownStatus = (status: string) =>
	(SHOWN_CONTROL_STATUSES as readonly string[]).includes(status);

const titlesOf = (db: Db, id: string) =>
	namesOf(db, controlTranslation.controlId, controlTranslation.title, id);

const TRANSLATED = { required: ['title'], optional: ['description'] } as const;

const REVIEWED = {
	slug: 'web address',
	groupId: 'group',
	status: 'status',
	position: 'position',
	evidence: 'evidence'
} as const;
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
		"Change a control's slug, group, status, position, published flag and evidence (the complete set of document ids). Publishing, withdrawing, and a status that shows or hides a published control each wait for your person and must be the only change. When an admin has put controls under review, any change to a published one waits.",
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
		position: positionField,
		published: z.boolean(),
		evidence: idListField
	}),
	output: controlAdmin,
	// A status crossing `shownControl`'s line shows or withdraws the control as the flag does.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: control.slug,
				groupId: control.groupId,
				status: control.status,
				position: control.position,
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
			input.position === current.position &&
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
	describe: (input, current) => {
		const label = current?.label ?? input.slug;
		if (!current || input.published !== current.published) {
			return `${input.published ? 'Publish' : 'Withdraw'} the control ${label}`;
		}
		if (shownStatus(input.status) === shownStatus(current.status)) {
			return reviewedChange(
				`published control ${label}`,
				changesOf(input, current, REVIEWED, REVIEWED_IDS)
			);
		}
		return `Set the published control ${label} to ${input.status.replace('_', ' ')}, which ${
			shownStatus(input.status) ? 'shows it on' : 'takes it off'
		} the portal`;
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, control, input.id, input.expectedUpdatedAt);
		const { id, evidence } = input;
		const meta = {
			slug: input.slug,
			groupId: input.groupId,
			status: input.status,
			position: input.position,
			published: input.published
		};
		await updateControl(ctx.db, id, meta);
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
	summary:
		"Write a control's title (required) and description per locale. A locale left out is unchanged. When an admin has put controls under review, a change to a published one waits for your person.",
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
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	review: { type: 'controls', when: (_input, current) => !!current?.published },
	describe: (input, current) =>
		reviewedText(
			`published control ${current?.label ?? input.id}`,
			readTranslationInput(input.translations, TRANSLATED).keys()
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, control, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, TRANSLATED);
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
	describe: (input, current) => `Delete the published control ${current?.label ?? input.id}`,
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
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

export const CONTROL_OPERATIONS = [
	listControls,
	getControl,
	createControlOp,
	updateControlOp,
	setControlTranslations,
	deleteControlOp
];
