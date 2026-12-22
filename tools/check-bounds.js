#!/usr/bin/env node
// Run before deploying a version whose operations bound text and lists
// (docs/self-hosting.md §7): lists every stored value longer than an operation
// now accepts for its field. Such a row still shows, but an edit from the
// console or an agent that sends the value back is refused until it is
// shortened. Read-only.
// Needs DATABASE_URL and nothing else, like tools/migrate.js, so it runs in
// the distroless image. Prints table, row id, column, length and bound: never
// a value. Exits 1 when it finds something, 0 when it finds nothing.
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

// The bounds, as src/lib/server/ops/content/shared.ts and src/lib/server/slug.ts
// declare them. tests/unit/check-bounds.test.ts reads the operations' schemas
// and fails when a bounded field is missing below or checked under another bound.
/** `TRANSLATION_MAX`: every translated field. */
const TRANSLATION_MAX = 20_000;
/** `AGREEMENT_BODY_MAX`: a version's text, which outgrows a translated field. */
const AGREEMENT_BODY_MAX = 200_000;
/** `SHORT_TEXT_MAX`: a label a list prints on one line. */
const SHORT_TEXT_MAX = 200;
/** `slugField`'s `.max(200)`. */
const SLUG_MAX = 200;
/** `URL_MAX`: a link. */
const URL_MAX = 2_000;
/** `ID_LIST_MAX`: a complete set of ids, as an editor submits its checkboxes. */
const ID_LIST_MAX = 200;
/** `DOMAIN_MAX`: a hostname, as DNS bounds it. */
const DOMAIN_MAX = 253;
/** `documents.upload_file`'s `textField(255)` for the filename. */
const FILENAME_MAX = 255;

/**
 * @typedef {{
 *   table: string;
 *   column: string;
 *   bound: number;
 *   fields: string[];
 *   id?: string;
 *   locale?: boolean;
 *   count?: boolean;
 * }} Check
 *
 * `column` is measured against `bound`, the row named by `id` (default `id`).
 * `locale` adds the translation's locale to the row. `count` counts the rows
 * per `column` instead, for a list. `fields` are the operation inputs the
 * bound comes from, as `<operation>:<path>`.
 */

/** @param {string} type @param {string} id @param {string[]} columns @returns {Check[]} */
const translations = (type, id, columns) =>
	columns.map((column) => ({
		table: `${type}_translation`,
		column,
		bound: TRANSLATION_MAX,
		id,
		locale: true,
		fields: ['set_translations', 'create'].map(
			(verb) => `${type === 'posture_statement' ? 'posture' : `${type}s`}.${verb}:translations.*.*`
		)
	}));

/** @type {Check[]} */
export const CHECKS = [
	// --- Slugs (slugField) ---------------------------------------------------
	{
		table: 'answer',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['answers.create:slug', 'answers.update:slug']
	},
	{
		table: 'certification',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['certifications.create:slug', 'certifications.update:slug']
	},
	{
		table: 'control',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['controls.create:slug', 'controls.update:slug']
	},
	{
		table: 'control_group',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['control_groups.create:slug']
	},
	{
		table: 'document',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['documents.create:slug', 'documents.update:slug']
	},
	{
		table: 'document_category',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['document_categories.create:slug']
	},
	{
		table: 'posture_statement',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['posture.create:slug', 'posture.update:slug']
	},
	{
		table: 'subprocessor',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['subprocessors.create:slug', 'subprocessors.update:slug']
	},
	{
		table: 'update_post',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['updates.create:slug', 'updates.update:slug']
	},
	{
		table: 'nda_template',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['agreements.create:slug', 'agreements.update:slug']
	},

	// --- Short text (SHORT_TEXT_MAX) -----------------------------------------
	{
		table: 'certification',
		column: 'framework',
		bound: SHORT_TEXT_MAX,
		fields: ['certifications.create:framework', 'certifications.update:framework']
	},
	{
		table: 'certification',
		column: 'issuer',
		bound: SHORT_TEXT_MAX,
		fields: ['certifications.create:issuer', 'certifications.update:issuer']
	},
	{
		table: 'subprocessor',
		column: 'name',
		bound: SHORT_TEXT_MAX,
		fields: ['subprocessors.create:name', 'subprocessors.update:name']
	},
	{
		table: 'subprocessor',
		column: 'legal_entity',
		bound: SHORT_TEXT_MAX,
		fields: ['subprocessors.create:legalEntity', 'subprocessors.update:legalEntity']
	},
	{
		table: 'subprocessor',
		column: 'region',
		bound: SHORT_TEXT_MAX,
		fields: ['subprocessors.create:region', 'subprocessors.update:region']
	},
	{
		table: 'subprocessor',
		column: 'hosting_provider',
		bound: SHORT_TEXT_MAX,
		fields: ['subprocessors.update:hostingProvider']
	},

	{
		table: 'subprocessor',
		column: 'domain',
		bound: DOMAIN_MAX,
		fields: ['subprocessors.create:domain', 'subprocessors.update:domain']
	},

	// --- Links (URL_MAX) -----------------------------------------------------
	{
		table: 'subprocessor',
		column: 'dpa_url',
		bound: URL_MAX,
		fields: ['subprocessors.update:dpaUrl']
	},
	{
		table: 'posture_statement',
		column: 'link_url',
		bound: URL_MAX,
		fields: ['posture.update:linkUrl']
	},

	// --- A file's name (documents.upload_file) -------------------------------
	{
		table: 'document_file',
		column: 'filename',
		bound: FILENAME_MAX,
		fields: ['documents.upload_file:filename']
	},

	// --- Answer library: a variant's question, and the lists an answer cites ----
	{
		table: 'answer_variant',
		column: 'question',
		bound: 500,
		fields: ['answers.add_variant:question']
	},
	{
		table: 'answer_outcome',
		column: 'question',
		bound: 2000,
		fields: ['answers.record_outcome:question']
	},
	{
		table: 'answer_gap',
		column: 'question',
		bound: 2000,
		fields: ['answers.report_gap:question']
	},
	{
		table: 'answer_reference',
		column: 'answer_id',
		bound: 20,
		count: true,
		fields: ['answers.set_references:references']
	},
	{
		table: 'answer_framework_ref',
		column: 'answer_id',
		bound: 50,
		count: true,
		fields: ['answers.set_framework_refs:refs']
	},

	// --- Lists of ids (ID_LIST_MAX) ------------------------------------------
	{
		table: 'control_evidence',
		column: 'control_id',
		bound: ID_LIST_MAX,
		count: true,
		fields: ['controls.update:evidence']
	},
	{
		table: 'document_group',
		column: 'document_id',
		bound: ID_LIST_MAX,
		count: true,
		fields: ['documents.update:groupIds']
	},
	{
		table: 'update_post_subprocessor',
		column: 'post_id',
		bound: ID_LIST_MAX,
		count: true,
		fields: ['updates.update:subprocessors']
	},

	// --- Translations (TRANSLATION_MAX) --------------------------------------
	...translations('answer', 'answer_id', ['question', 'answer']),
	...translations('certification', 'certification_id', ['scope']),
	...translations('control', 'control_id', ['title', 'description']),
	{
		table: 'control_group_translation',
		column: 'name',
		bound: TRANSLATION_MAX,
		id: 'group_id',
		locale: true,
		fields: ['control_groups.create:translations.*.*', 'control_groups.update:translations.*.*']
	},
	{
		table: 'control_group_translation',
		column: 'description',
		bound: TRANSLATION_MAX,
		id: 'group_id',
		locale: true,
		fields: ['control_groups.create:translations.*.*', 'control_groups.update:translations.*.*']
	},
	{
		table: 'document_category_translation',
		column: 'name',
		bound: TRANSLATION_MAX,
		id: 'category_id',
		locale: true,
		fields: [
			'document_categories.create:translations.*.*',
			'document_categories.update:translations.*.*'
		]
	},
	{
		table: 'answer_category_translation',
		column: 'name',
		bound: TRANSLATION_MAX,
		id: 'category_id',
		locale: true,
		fields: [
			'answer_categories.create:translations.*.*',
			'answer_categories.update:translations.*.*'
		]
	},
	{
		table: 'answer_category',
		column: 'slug',
		bound: SLUG_MAX,
		fields: ['answer_categories.create:slug']
	},
	...translations('document', 'document_id', ['title', 'summary']),
	...translations('posture_statement', 'statement_id', ['label', 'statement']),
	...translations('subprocessor', 'subprocessor_id', ['purpose', 'data_categories']),
	// Not through `translations()`: the table is `update_post` while the
	// operations read `updates.*`.
	...['title', 'body'].map((column) => ({
		table: 'update_post_translation',
		column,
		bound: TRANSLATION_MAX,
		id: 'post_id',
		locale: true,
		fields: ['updates.set_translations:translations.*.*', 'updates.create:translations.*.*']
	})),
	// The table is `nda_template` while the operations read `agreements.*`.
	...['name', 'description'].map((column) => ({
		table: 'nda_template_translation',
		column,
		bound: TRANSLATION_MAX,
		id: 'template_id',
		locale: true,
		fields: ['agreements.set_translations:translations.*.*', 'agreements.create:translations.*.*']
	})),
	// A version's text, one row per locale, as `agreements.set_body` writes it,
	// under its own bound.
	{
		table: 'nda_template_body',
		column: 'body_md',
		bound: AGREEMENT_BODY_MAX,
		id: 'version_id',
		locale: true,
		fields: ['agreements.set_body:bodies.*']
	}
];

/**
 * @typedef {{ fields: string[]; within?: string }} NotStored
 *
 * Bounded inputs that no stored value is measured against, because they are
 * not stored as they arrive. `within` names the field, as `<operation>:<path>`,
 * whose check covers what the input becomes; tests/unit/check-bounds.test.ts
 * holds the input's bound to at most that field's, so a stored value cannot
 * outgrow it. An input with no `within` becomes nothing that is kept as it is.
 */

/** @type {NotStored[]} */
export const NOT_STORED = [
	// A row becomes an answer translation, kept under `set_translations`' bound.
	{
		fields: ['answers.import:rows[].question', 'answers.import:rows[].answer'],
		within: 'answers.set_translations:translations.*.*'
	},
	// How many rows one call carries: each is its own answer, none a list.
	{ fields: ['answers.import:rows'] },
	// A group's whole order, and the order the caller last read: one becomes
	// each control's position, the other is compared, and no list is kept.
	{ fields: ['controls.reorder:ids', 'controls.reorder:expectedOrder'] },
	// The same for a category's FAQ answers.
	{ fields: ['answers.reorder:ids', 'answers.reorder:expectedOrder'] },
	// And for a category's documents.
	{ fields: ['documents.reorder:ids', 'documents.reorder:expectedOrder'] },
	// The home page's pinned documents: each becomes a pin position, and the
	// list last read is compared.
	{ fields: ['documents.pin:pinned', 'documents.pin:expectedOrder'] },
	// The same for the whole list of certifications, which has no parent.
	{ fields: ['certifications.reorder:ids', 'certifications.reorder:expectedOrder'] },
	// And of the subprocessors, which have no parent either.
	{ fields: ['subprocessors.reorder:ids', 'subprocessors.reorder:expectedOrder'] },
	// And of each kind of category: control groups, document and FAQ categories.
	{ fields: ['control_groups.reorder:ids', 'control_groups.reorder:expectedOrder'] },
	{ fields: ['document_categories.reorder:ids', 'document_categories.reorder:expectedOrder'] },
	{ fields: ['answer_categories.reorder:ids', 'answer_categories.reorder:expectedOrder'] },
	// A logo's bytes: stored as an object, never in a column.
	{ fields: ['subprocessors.set_logo:logo.contentBase64'] },
	// The home page's statements and the rest: each becomes a position and a
	// published flag, and the order last read is compared.
	{
		fields: [
			'posture.reorder:shown',
			'posture.reorder:hidden',
			'posture.reorder:expectedOrder.shown',
			'posture.reorder:expectedOrder.hidden'
		]
	}
];

/**
 * @typedef {{ table: string; row: string; column: string; length: number; bound: number }} Finding
 */

/**
 * Every stored value over its bound. Lengths are counted as the operations
 * count them, in UTF-16 code units, so a value is read only when Postgres's
 * count of code points already puts it past half its bound, and measured here.
 *
 * @param {import('postgres').Sql} sql
 * @returns {Promise<Finding[]>}
 */
export async function findOverBounds(sql) {
	/** @type {Finding[]} */
	const findings = [];
	for (const check of CHECKS) {
		if (check.count) {
			const rows = await sql`
				SELECT ${sql(check.column)}::text AS row, count(*)::int AS length
				FROM ${sql(check.table)}
				GROUP BY 1
				HAVING count(*) > ${check.bound}
				ORDER BY 1`;
			for (const row of rows) {
				findings.push({
					table: check.table,
					row: row.row,
					column: `${check.column} (rows)`,
					length: row.length,
					bound: check.bound
				});
			}
			continue;
		}

		const rows = await sql`
			SELECT ${sql(check.id ?? 'id')}::text AS row,
				${check.locale ? sql`locale` : sql`NULL`} AS locale,
				${sql(check.column)} AS value
			FROM ${sql(check.table)}
			WHERE char_length(${sql(check.column)}) > ${Math.floor(check.bound / 2)}
			ORDER BY 1, 2`;
		for (const row of rows) {
			const length = String(row.value).length;
			if (length <= check.bound) continue;
			findings.push({
				table: check.table,
				row: row.locale ? `${row.row} (${row.locale})` : row.row,
				column: check.column,
				length,
				bound: check.bound
			});
		}
	}
	return findings;
}

async function main() {
	const url = process.env.DATABASE_URL;
	if (!url) {
		console.error('DATABASE_URL is not set.');
		process.exit(1);
	}

	const client = postgres(url, { max: 1, onnotice: () => {} });
	let findings;
	try {
		findings = await findOverBounds(client);
	} finally {
		await client.end();
	}

	if (findings.length === 0) {
		console.log('every stored value is within the bounds the operations enforce');
		return;
	}
	console.log('table\trow\tcolumn\tlength\tbound');
	for (const finding of findings) {
		console.log(
			[finding.table, finding.row, finding.column, finding.length, finding.bound].join('\t')
		);
	}
	console.log(
		`${findings.length} stored value(s) are longer than an operation accepts; an edit that sends one back is refused until it is shortened`
	);
	process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
