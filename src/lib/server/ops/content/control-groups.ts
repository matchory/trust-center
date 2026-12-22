import { eq } from 'drizzle-orm';
import { controlGroups } from '../../content/categories';
import { control } from '../../db/schema';
import { categoryOperations } from './categories';

const ops = categoryOperations({
	plural: 'control_groups',
	type: 'control_group',
	noun: 'control group',
	nouns: 'control groups',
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
export const deleteControlGroupOp = ops.delete;

export const CONTROL_GROUP_OPERATIONS = [
	listControlGroupsOp,
	createControlGroupOp,
	updateControlGroupOp,
	deleteControlGroupOp
];
