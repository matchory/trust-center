import { eq } from 'drizzle-orm';
import { answerCategories } from '../../content/categories';
import { answer } from '../../db/schema';
import { categoryOperations } from './categories';

/** The FAQ categories page's actions (`admin/faq/categories`) as operations. */
const ops = categoryOperations({
	plural: 'answer_categories',
	type: 'answer_category',
	noun: 'FAQ category',
	nouns: 'FAQ categories',
	short: 'category',
	store: answerCategories,
	holds: { column: answer.categoryId, word: 'answers' },
	description: false,
	review: { type: 'answers', published: eq(answer.published, true) },
	requireDefaultName: true
});

export const listAnswerCategoriesOp = ops.list;
export const createAnswerCategoryOp = ops.create;
export const updateAnswerCategoryOp = ops.update;
export const reorderAnswerCategoriesOp = ops.reorder;
export const deleteAnswerCategoryOp = ops.delete;

export const ANSWER_CATEGORY_OPERATIONS = [
	listAnswerCategoriesOp,
	createAnswerCategoryOp,
	updateAnswerCategoryOp,
	reorderAnswerCategoriesOp,
	deleteAnswerCategoryOp
];
