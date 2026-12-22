import { sql } from 'drizzle-orm';
import { check, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { servicePrincipal } from './service-principals';

/**
 * An operator-defined label an external system may assert against a domain
 * (spec §4). Rows, not free text: the API may only assert a key that already
 * exists, because a client scoped to a set of labels can reach every label the
 * moment naming a new one creates it.
 */
export const label = pgTable('label', {
	id: uuid('id').primaryKey().defaultRandom(),
	key: text('key').notNull().unique(),
	/**
	 * What staff read: every list and picker names a label by this, and the key
	 * stays the identifier a CRM sends and the audit log records. Existing
	 * labels got their key as their name (migration 0062).
	 */
	name: text('name').notNull(),
	description: text('description'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

/**
 * A fact: this domain pattern carries this label, asserted by this API client.
 *
 * `pattern` reuses `RULE_PATTERN` and `patternMatches` from
 * `access/rules.ts` verbatim (spec §5.1) — one implementation of "does this
 * domain match this pattern", not two that drift.
 *
 * `asserted_by` survives the client being disabled: a fact outlives the
 * integration that wrote it, which is exactly why spec §9 gives staff a delete.
 */
export const domainLabel = pgTable(
	'domain_label',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		pattern: text('pattern').notNull(),
		labelId: uuid('label_id')
			.notNull()
			// Cascade, unlike the rule reference: a fact is re-assertable state a
			// CRM owns, so a label's removal removing its facts loses nothing an
			// operator authored. A rule is policy, and deleting one silently would.
			.references(() => label.id, { onDelete: 'cascade' }),
		assertedBy: uuid('asserted_by')
			.notNull()
			.references(() => servicePrincipal.id),
		assertedAt: timestamp('asserted_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		unique('domain_label_pattern_label_unique').on(table.pattern, table.labelId),
		// The lookup matches stored patterns by equality against lowercase
		// candidates (`candidatePatterns`), so a row in any other spelling would
		// stop matching without a word. The writer normalises; this refuses what
		// did not come through it.
		check('domain_label_pattern_normal', sql`${table.pattern} = lower(btrim(${table.pattern}))`)
	]
);

/**
 * Which labels an API client may assert (spec §5.3). Without this bound, declarative
 * sync and scoped clients contradict each other: a client scoped to `customer`
 * sending the full set for a domain would retract `partner`, a label it was
 * explicitly not trusted with.
 */
export const servicePrincipalLabel = pgTable(
	'service_principal_label',
	{
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		labelId: uuid('label_id')
			.notNull()
			.references(() => label.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.principalId, table.labelId] })]
);
