import { m } from '#lib/paraglide/messages.js';
import { eq } from 'drizzle-orm';
import { documentCategories } from '../../content/categories';
import { document } from '../../db/schema';
import { categoryOperations } from './categories';

const ops = categoryOperations({
	plural: 'document_categories',
	type: 'document_category',
	noun: 'document category',
	nouns: 'document categories',
	sentences: { item: m.pending_item_document_category },
	short: 'category',
	store: documentCategories,
	holds: { column: document.categoryId, word: 'documents' },
	description: false,
	review: { type: 'documents', published: eq(document.status, 'published') },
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
