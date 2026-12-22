import { index, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { document } from './documents';
import { ndaTemplate } from './nda';

export const accessGroup = pgTable('access_group', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: text('slug').notNull().unique(),
	position: integer('position').notNull().default(0),
	/** RESTRICT: a cascade would drop requirement rows and unlock every grant waiting on them. */
	ndaTemplateId: uuid('nda_template_id').references(() => ndaTemplate.id, {
		onDelete: 'restrict'
	}),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	/** The version the group's editor saves against: a reorder must not move it. */
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const accessGroupTranslation = pgTable(
	'access_group_translation',
	{
		groupId: uuid('group_id')
			.notNull()
			.references(() => accessGroup.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		name: text('name').notNull(),
		description: text('description')
	},
	(table) => [primaryKey({ columns: [table.groupId, table.locale] })]
);

export const documentGroup = pgTable(
	'document_group',
	{
		documentId: uuid('document_id')
			.notNull()
			.references(() => document.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id')
			.notNull()
			.references(() => accessGroup.id, { onDelete: 'cascade' })
	},
	(table) => [
		primaryKey({ columns: [table.documentId, table.groupId] }),
		index('document_group_group_idx').on(table.groupId)
	]
);
