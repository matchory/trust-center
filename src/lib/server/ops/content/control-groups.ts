import { m } from '#lib/paraglide/messages.js';
import { eq } from 'drizzle-orm';
import { controlGroups } from '../../content/categories';
import { control } from '../../db/schema';
import { categoryOperations } from './categories';

/**
 * The control groups page's actions (`admin/controls/groups`) as operations. A
 * group's names and descriptions travel with `create` and `update`, as the
 * page's forms send them.
 */
const ops = categoryOperations({
	plural: 'control_groups',
	type: 'control_group',
	noun: 'control group',
	nouns: 'control groups',
	sentences: { item: m.pending_item_control_group, reorder: m.pending_reorder_control_groups },
	short: 'group',
	store: controlGroups,
	holds: { column: control.groupId, word: 'controls' },
	description: true,
	review: { type: 'controls', published: eq(control.published, true) },
	requireDefaultName: false
});

export const listControlGroupsOp = ops.list;
export const createControlGroupOp = ops.create;
export const updateControlGroupOp = ops.update;
export const reorderControlGroupsOp = ops.reorder;
export const deleteControlGroupOp = ops.delete;

export const CONTROL_GROUP_OPERATIONS = [
	listControlGroupsOp,
	createControlGroupOp,
	updateControlGroupOp,
	reorderControlGroupsOp,
	deleteControlGroupOp
];
