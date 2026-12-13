import { documentCategories } from '../../content/categories';
import { document } from '../../db/schema';
import { categoryOperations } from './categories';

/** The document categories page's actions (`admin/documents/categories`) as operations. */
const ops = categoryOperations({
	plural: 'document_categories',
	type: 'document_category',
	noun: 'document category',
	nouns: 'document categories',
	short: 'category',
	store: documentCategories,
	holds: { column: document.categoryId, word: 'documents' },
	description: false,
	requireDefaultName: true
});

export const listDocumentCategoriesOp = ops.list;
export const createDocumentCategoryOp = ops.create;
export const updateDocumentCategoryOp = ops.update;
export const deleteDocumentCategoryOp = ops.delete;

export const DOCUMENT_CATEGORY_OPERATIONS = [
	listDocumentCategoriesOp,
	createDocumentCategoryOp,
	updateDocumentCategoryOp,
	deleteDocumentCategoryOp
];
