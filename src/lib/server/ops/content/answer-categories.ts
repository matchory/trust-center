import { m } from '#lib/paraglide/messages.js';
import { publishedAnswer } from '../../content/answers';
import { answerCategories } from '../../content/categories';
import { answer } from '../../db/schema';
import { categoryOperations } from './categories';

const ops = categoryOperations({
	plural: 'answer_categories',
	type: 'answer_category',
	noun: 'FAQ category',
	nouns: 'FAQ categories',
	sentences: { item: m.pending_item_answer_category, reorder: m.pending_reorder_answer_categories },
	short: 'category',
	store: answerCategories,
	holds: { column: answer.categoryId, word: 'answers' },
	description: false,
	review: { type: 'answers', published: publishedAnswer() },
	requireDefaultName: true,
	hidesUnnamed: false
});

export const listAnswerCategoriesOp = ops.list;
export const createAnswerCategoryOp = ops.create;
export const updateAnswerCategoryOp = ops.update;
export const reorderAnswerCategoriesOp = ops.reorder;
export const deleteAnswerCategoryTranslationOp = ops.removeTranslation;
export const deleteAnswerCategoryOp = ops.delete;

export const ANSWER_CATEGORY_OPERATIONS = [
	listAnswerCategoriesOp,
	createAnswerCategoryOp,
	updateAnswerCategoryOp,
	reorderAnswerCategoriesOp,
	deleteAnswerCategoryTranslationOp,
	deleteAnswerCategoryOp
];
