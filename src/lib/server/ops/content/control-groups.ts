import { m } from '#lib/paraglide/messages.js';
import { controlGroups } from '../../content/categories';
import { publishedControl } from '../../content/controls';
import { control } from '../../db/schema';
import { categoryOperations } from './categories';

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
	review: { type: 'controls', published: publishedControl() },
	requireDefaultName: false,
	hidesUnnamed: true
});

export const listControlGroupsOp = ops.list;
export const createControlGroupOp = ops.create;
export const updateControlGroupOp = ops.update;
export const reorderControlGroupsOp = ops.reorder;
export const deleteControlGroupTranslationOp = ops.removeTranslation;
export const deleteControlGroupOp = ops.delete;

export const CONTROL_GROUP_OPERATIONS = [
	listControlGroupsOp,
	createControlGroupOp,
	updateControlGroupOp,
	reorderControlGroupsOp,
	deleteControlGroupTranslationOp,
	deleteControlGroupOp
];
