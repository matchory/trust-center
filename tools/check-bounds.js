#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

// Copied, since the distroless image carries no application source; tests/unit/check-bounds.test.ts
// holds them to the operations' own bounds.
const TRANSLATION_MAX = 20_000;
const AGREEMENT_BODY_MAX = 200_000;
const SHORT_TEXT_MAX = 200;
const SLUG_MAX = 200;
const URL_MAX = 2_000;
const ID_LIST_MAX = 200;
/** `DOMAIN_MAX`: a hostname, as DNS bounds it. */
const DOMAIN_MAX = 253;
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
 * `fields` are the operation inputs the bound comes from, for the unit test. `count` bounds the
 * number of rows per `column` instead of a length.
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

	{
		table: 'document_file',
		column: 'filename',
		bound: FILENAME_MAX,
		fields: ['documents.upload_file:filename']
	},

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
	...['title', 'body'].map((column) => ({
		table: 'update_post_translation',
		column,
		bound: TRANSLATION_MAX,
		id: 'post_id',
		locale: true,
		fields: ['updates.set_translations:translations.*.*', 'updates.create:translations.*.*']
	})),
	...['name', 'description'].map((column) => ({
		table: 'nda_template_translation',
		column,
		bound: TRANSLATION_MAX,
		id: 'template_id',
		locale: true,
		fields: ['agreements.set_translations:translations.*.*', 'agreements.create:translations.*.*']
	})),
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
 * Inputs not stored as they arrive. `within` is the field whose check covers what they become.
 */

/** @type {NotStored[]} */
export const NOT_STORED = [
	{
		fields: ['answers.import:rows[].question', 'answers.import:rows[].answer'],
		within: 'answers.set_translations:translations.*.*'
	},
	{ fields: ['answers.import:rows'] },
	// A reorder's ids become positions and its last-read order is only compared: no list is kept.
	{ fields: ['controls.reorder:ids', 'controls.reorder:expectedOrder'] },
	{ fields: ['answers.reorder:ids', 'answers.reorder:expectedOrder'] },
	{ fields: ['documents.reorder:ids', 'documents.reorder:expectedOrder'] },
	{
		fields: [
			'documents.pin:pinned',
			'documents.pin:expectedOrder',
			'documents.pin:expectedVersions'
		]
	},
	{ fields: ['certifications.reorder:ids', 'certifications.reorder:expectedOrder'] },
	{ fields: ['subprocessors.reorder:ids', 'subprocessors.reorder:expectedOrder'] },
	{ fields: ['control_groups.reorder:ids', 'control_groups.reorder:expectedOrder'] },
	{ fields: ['document_categories.reorder:ids', 'document_categories.reorder:expectedOrder'] },
	{ fields: ['answer_categories.reorder:ids', 'answer_categories.reorder:expectedOrder'] },
	// Stored as an object, never in a column.
	{ fields: ['subprocessors.set_logo:logo.contentBase64'] },
	// Positions and a published flag: no list is kept.
	{
		fields: [
			'posture.reorder:shown',
			'posture.reorder:hidden',
			'posture.reorder:expectedOrder.shown',
			'posture.reorder:expectedOrder.hidden',
			'posture.reorder:expectedVersions'
		]
	}
];

/**
 * @typedef {{ table: string; row: string; column: string; length: number; bound: number }} Finding
 */

/**
 * Operations count UTF-16 code units and Postgres code points, so Postgres only preselects, at half
 * the bound, and the length is measured here.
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
