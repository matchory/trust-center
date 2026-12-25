import { sql } from 'drizzle-orm';
import {
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid
} from 'drizzle-orm/pg-core';
import { requester } from './requesters';

/** Never deleted, and RESTRICT here: a cascade would unlock every grant waiting on it. */
export const ndaTemplate = pgTable('nda_template', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: text('slug').notNull().unique(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const ndaTemplateTranslation = pgTable(
	'nda_template_translation',
	{
		templateId: uuid('template_id')
			.notNull()
			.references(() => ndaTemplate.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		name: text('name').notNull(),
		description: text('description')
	},
	(table) => [primaryKey({ columns: [table.templateId, table.locale] })]
);

/** `effective_from` is null until published. After that the text may not change. */
export const ndaTemplateVersion = pgTable(
	'nda_template_version',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		templateId: uuid('template_id')
			.notNull()
			.references(() => ndaTemplate.id, { onDelete: 'restrict' }),
		version: integer('version').notNull(),
		effectiveFrom: timestamp('effective_from', { withTimezone: true }),
		firstAcceptedAt: timestamp('first_accepted_at', { withTimezone: true }),
		retiredAt: timestamp('retired_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('nda_template_version_template_idx').on(table.templateId, table.effectiveFrom),
		check('nda_template_version_number_check', sql`${table.version} >= 1`),
		unique('nda_template_version_template_id_version_unique').on(table.templateId, table.version)
	]
);

/** A version is effective only when every enabled locale has a body. */
export const ndaTemplateBody = pgTable(
	'nda_template_body',
	{
		versionId: uuid('version_id')
			.notNull()
			.references(() => ndaTemplateVersion.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		bodyMd: text('body_md').notNull(),
		sha256: text('sha256').notNull()
	},
	(table) => [primaryKey({ columns: [table.versionId, table.locale] })]
);

/** Person and company are copied: an erasure blanks `requester`, and evidence must survive. */
export const ndaAcceptance = pgTable(
	'nda_acceptance',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		requesterId: uuid('requester_id')
			.notNull()
			.references(() => requester.id, { onDelete: 'cascade' }),
		versionId: uuid('version_id')
			.notNull()
			.references(() => ndaTemplateVersion.id, { onDelete: 'restrict' }),
		method: text('method').notNull().default('clickthrough'),
		acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
		ip: text('ip'),
		ua: text('ua'),
		typedName: text('typed_name').notNull(),
		email: text('email').notNull(),
		company: text('company').notNull(),
		companyDomain: text('company_domain').notNull(),
		templateSha256: text('template_sha256').notNull(),
		recordPdfKey: text('record_pdf_key')
	},
	(table) => [
		unique('nda_acceptance_person_version_key').on(table.requesterId, table.versionId),
		index('nda_acceptance_domain_idx').on(table.companyDomain),
		check('nda_acceptance_method_check', sql`${table.method} IN ('clickthrough')`)
	]
);
