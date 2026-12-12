import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordEvent } from '../../audit';
import {
	createControlGroup,
	deleteControlGroup,
	listControlGroups,
	setControlGroupTranslation,
	updateControlGroup
} from '../../content/controls';
import type { Db } from '../../db';
import { control, controlGroup, controlGroupTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	auditName,
	createSlug,
	expectedUpdatedAt,
	lockCurrent,
	namesOf,
	positionField,
	readTranslationInput,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The control groups page's actions as operations (operations spec
 * §Operations), one to one with `admin/controls/groups`, so their audit events
 * are the console's events. A group's names travel with `create` and `update`,
 * as the page's forms send them. A group has no published state, so every
 * operation is open to an agent; what an agent must not do is delete a group
 * that still holds controls, which nobody may do.
 */

const groupAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	position: z.number(),
	names: z.record(z.string(), z.string()),
	descriptions: z.record(z.string(), z.string().nullable()),
	updatedAt: z.string()
});

async function adminShape(db: Db, id: string) {
	const row = (await listControlGroups(db)).find((group) => group.id === id);
	if (!row) throw new OpError('not_found');
	return toShape(row);
}

function toShape(row: Awaited<ReturnType<typeof listControlGroups>>[number]) {
	const { translations, ...rest } = withIsoUpdatedAt(row);
	return {
		...rest,
		descriptions: Object.fromEntries(translations.map((t) => [t.locale, t.description]))
	};
}

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'control_group',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/** A group's name per locale: what a person reads it by. */
const namesOfGroup = (db: Db, id: string) =>
	namesOf(
		db,
		controlGroupTranslation,
		controlGroupTranslation.groupId,
		controlGroupTranslation.locale,
		controlGroupTranslation.name,
		id
	);

/** A locale with an empty name is skipped; one with a name is written. */
const readNames = (translations: Record<string, Record<string, string>>) =>
	readTranslationInput(translations, { required: ['name'], optional: ['description'] });

async function writeNames(db: Db, id: string, values: ReturnType<typeof readNames>) {
	for (const [locale, entry] of values) {
		await setControlGroupTranslation(db, id, locale, {
			name: entry.name!,
			description: entry.description ?? null
		});
	}
}

const names = { translations: translationsInput };

export const listControlGroupsOp = defineOperation({
	name: 'control_groups.list',
	title: 'List control groups',
	summary: 'List every control group with its names and descriptions per locale.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(groupAdmin),
	run: async (ctx) => (await listControlGroups(ctx.db)).map(toShape)
});

export const createControlGroupOp = defineOperation({
	name: 'control_groups.create',
	title: 'Create control group',
	summary:
		'Create a control group. A locale with an empty name is skipped; a description needs a name. Without a slug, one is made from the name in the default locale.',
	role: 'approver',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField.optional(), position: positionField.default(0), ...names }),
	output: groupAdmin,
	run: async (ctx, input) => {
		const values = readNames(input.translations);
		const name = auditName(
			Object.fromEntries([...values].map(([locale, entry]) => [locale, entry.name!]))
		);
		const slug = await createSlug(ctx.db, controlGroup, controlGroup.slug, input.slug, name);
		const id = await createControlGroup(ctx.db, { slug, position: input.position });
		await writeNames(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'control_group.created',
			...audited(ctx, id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateControlGroupOp = defineOperation({
	name: 'control_groups.update',
	title: 'Update control group',
	summary:
		"Change a control group's position and names. A locale with an empty name is skipped; a locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		// Omitted is unchanged: the console's form has no position input.
		position: positionField.optional(),
		...names
	}),
	output: groupAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, controlGroup, input.id, input.expectedUpdatedAt);
		await updateControlGroup(ctx.db, input.id, {
			...(input.position !== undefined && { position: input.position })
		});
		await writeNames(ctx.db, input.id, readNames(input.translations));
		await recordEvent(ctx.db, {
			action: 'control_group.updated',
			...audited(ctx, input.id),
			meta: { name: auditName(await namesOfGroup(ctx.db, input.id)) }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteControlGroupOp = defineOperation({
	name: 'control_groups.delete',
	title: 'Delete control group',
	summary: 'Delete an empty control group. A group that still holds controls is refused.',
	role: 'approver',
	destructive: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		// `control.group_id` cascades, so deleting a non-empty group would destroy
		// its controls, published ones included. The group row is locked first:
		// inserting a control takes a key-share lock on it, so a control cannot
		// arrive between the check and the delete.
		const [row] = await ctx.db
			.select({ id: controlGroup.id })
			.from(controlGroup)
			.where(eq(controlGroup.id, input.id))
			.for('update');
		if (!row) throw new OpError('not_found');

		const [held] = await ctx.db
			.select({ id: control.id })
			.from(control)
			.where(eq(control.groupId, input.id))
			.limit(1);
		if (held) {
			throw new OpError('precondition', { field: 'id', detail: 'group has controls' });
		}

		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await namesOfGroup(ctx.db, input.id));
		// Only a row that went is recorded: the log is append-only.
		if (!(await deleteControlGroup(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'control_group.deleted',
			...audited(ctx, input.id),
			meta: name ? { name } : undefined
		});
		return { deleted: true as const };
	}
});

export const CONTROL_GROUP_OPERATIONS = [
	listControlGroupsOp,
	createControlGroupOp,
	updateControlGroupOp,
	deleteControlGroupOp
];
