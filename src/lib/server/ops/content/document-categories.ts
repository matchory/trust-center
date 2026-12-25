import { m } from '#lib/paraglide/messages.js';
import { documentCategories } from '../../content/categories';
import { publishedDocument } from '../../content/documents';
import { document } from '../../db/schema';
import { categoryOperations } from './categories';

const ops = categoryOperations({
	plural: 'document_categories',
	type: 'document_category',
	noun: 'document category',
	nouns: 'document categories',
	sentences: {
		item: m.pending_item_document_category,
		reorder: m.pending_reorder_document_categories
	},
	short: 'category',
	store: documentCategories,
	holds: { column: document.categoryId, word: 'documents' },
	description: false,
	review: { type: 'documents', published: publishedDocument() },
	requireDefaultName: true,
	hidesUnnamed: true
});

export const listDocumentCategoriesOp = ops.list;
export const createDocumentCategoryOp = ops.create;
export const updateDocumentCategoryOp = ops.update;
export const reorderDocumentCategoriesOp = ops.reorder;
export const deleteDocumentCategoryTranslationOp = ops.removeTranslation;
export const deleteDocumentCategoryOp = ops.delete;

export const DOCUMENT_CATEGORY_OPERATIONS = [
	listDocumentCategoriesOp,
	createDocumentCategoryOp,
	updateDocumentCategoryOp,
	reorderDocumentCategoriesOp,
	deleteDocumentCategoryTranslationOp,
	deleteDocumentCategoryOp
];
