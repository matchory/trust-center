import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caught, inConsole, opsModules, trackPeople, type Actor } from '../helpers/ops';
import { blankPdf } from '../helpers/pdf';

type Row = Record<string, unknown> & { id: string; updatedAt: string };

const people = trackPeople();
const created: [PgColumn, string][] = [];
let admin: string;

async function run<T = Row>(name: string, actor: Actor, input: unknown): Promise<T> {
	const { getOperation, runOperation } = await opsModules();
	return runOperation(getOperation(name)!, actor, input, { locale: 'en' }) as Promise<T>;
}

const asAdmin = <T = Row>(name: string, input: unknown) => run<T>(name, inConsole(admin), input);

const slug = () => `names-${randomUUID().slice(0, 8)}`;

const texts = (item: string, name: string, other: Record<string, string> = {}) => ({
	en: { [name]: `EN ${item}`, ...other },
	de: { [name]: `DE ${item}`, ...other }
});

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map((key) => [key, row[key]]));

const versioned = (row: Row) => ({ id: row.id, expectedUpdatedAt: row.updatedAt });

const SETTINGS: Record<string, string[]> = {
	answers: ['slug', 'categoryId', 'tier', 'ownerStaffId', 'reviewIntervalDays'],
	controls: ['slug', 'groupId', 'status', 'ownerStaffId', 'reviewIntervalDays'],
	posture: ['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl'],
	documents: ['slug', 'categoryId', 'groupIds', 'ownerStaffId', 'reviewIntervalDays'],
	updates: ['slug', 'kind']
};

const settings = (type: string, row: Row) => ({
	...versioned(row),
	...pick(row, SETTINGS[type]!),
	...(type === 'controls' && { evidence: [] }),
	...(type === 'updates' && { subprocessors: [] })
});

const CATEGORIES = [
	['answerCategory', 'answer_categories'],
	['controlGroup', 'control_groups'],
	['documentCategory', 'document_categories']
] as const;

const items = {} as Record<
	| 'answerCategory'
	| 'controlGroup'
	| 'documentCategory'
	| 'answer'
	| 'control'
	| 'posture'
	| 'document',
	[Row, Row]
> & { update: Row; agreement: Row };
let versions: { published: Row; draft: Row };

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'en,de',
		DEFAULT_LOCALE: 'en',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'pending-names-'))
	});
	const { db, schema } = await opsModules();
	const { REVIEW_TYPES, setReviewedTypes } = await import('../../src/lib/server/ops/review');
	await setReviewedTypes(db, REVIEW_TYPES);
	admin = await people.person('admin');

	const make = async (op: string, id: PgColumn, translations: object, input: object = {}) => {
		const row = await asAdmin(`${op}.create`, { slug: slug(), translations, ...input });
		created.push([id, row.id]);
		return row;
	};
	const pair = async (make: (n: number) => Promise<Row>): Promise<[Row, Row]> => [
		await make(1),
		await make(2)
	];
	const publish = (type: string, row: Row, values: object) =>
		asAdmin(`${type}.update`, { ...settings(type, row), ...values });

	for (const [key, op] of CATEGORIES) {
		items[key] = await pair((n) => make(op, schema[key].id, texts(`${key} ${n}`, 'name')));
	}
	const answerCategory = items.answerCategory[0].id;
	const controlGroup = items.controlGroup[0].id;
	const documentCategory = items.documentCategory[0].id;

	items.answer = await pair(async (n) =>
		publish(
			'answers',
			await make(
				'answers',
				schema.answer.id,
				texts(`answer ${n}`, 'question', { answer: 'Text' }),
				{
					categoryId: answerCategory,
					tier: 'public'
				}
			),
			{ published: true }
		)
	);
	items.control = await pair(async (n) =>
		publish(
			'controls',
			await make('controls', schema.control.id, texts(`control ${n}`, 'title'), {
				groupId: controlGroup,
				status: 'implemented'
			}),
			{ published: true }
		)
	);
	items.posture = await pair(async (n) =>
		publish(
			'posture',
			await make(
				'posture',
				schema.postureStatement.id,
				texts(`posture ${n}`, 'label', { statement: 'Text' })
			),
			{ published: true }
		)
	);
	items.document = await pair(async (n) =>
		asAdmin('documents.set_status', {
			...versioned(
				await make('documents', schema.document.id, texts(`document ${n}`, 'title'), {
					categoryId: documentCategory,
					tier: 'public'
				})
			),
			status: 'published'
		})
	);
	items.update = await publish(
		'updates',
		await make('updates', schema.updatePost.id, texts('update', 'title', { body: 'Text' }), {
			kind: 'advisory'
		}),
		{ publishedAt: '2026-01-01T00:00:00Z' }
	);

	const { id: templateId } = await make(
		'agreements',
		schema.ndaTemplate.id,
		texts('agreement', 'name')
	);
	const version = async () => {
		const { versionId } = await asAdmin<{ versionId: string }>('agreements.create_version', {
			templateId
		});
		const { versions } = await asAdmin<{ versions: Row[] }>('agreements.get', { id: templateId });
		return asAdmin('agreements.set_body', {
			versionId,
			expectedUpdatedAt: versions.find((row) => row.id === versionId)!.updatedAt,
			bodies: { en: 'Secret.', de: 'Geheim.' }
		});
	};
	const first = await version();
	versions = {
		published: await asAdmin('agreements.publish_version', {
			versionId: first.id,
			expectedUpdatedAt: first.updatedAt
		}),
		draft: await version()
	};
	items.agreement = await asAdmin('agreements.get', { id: templateId });
	for (const [key, op] of CATEGORIES) {
		const rows = await asAdmin<Row[]>(`${op}.list`, {});
		items[key] = items[key].map(({ id }) => rows.find((row) => row.id === id)!) as [Row, Row];
	}
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	const { REVIEW_SETTING_KEY } = await import('../../src/lib/server/ops/review');
	await db.delete(schema.setting).where(eq(schema.setting.key, REVIEW_SETTING_KEY));
	const { templateId } = schema.ndaTemplateVersion;
	const own = created.filter(([column]) => column === schema.ndaTemplate.id).map(([, id]) => id);
	await db.delete(schema.ndaTemplateVersion).where(inArray(templateId, own));
	for (const [column, id] of created.reverse()) {
		await db.delete(column.table).where(eq(column, id));
	}
	await people.release();
});

const removal = (row: Row) => ({ ...versioned(row), locale: 'de' });
const write = (row: Row, text: Record<string, string>) => ({
	...versioned(row),
	translations: { de: text }
});

/** Our two in each other's place, among whatever else the table holds. */
async function exchanged(op: string, [first, second]: [Row, Row]) {
	const rows = await asAdmin<Row[]>(`${op}.list`, {});
	const other = new Map([
		[first.id, second.id],
		[second.id, first.id]
	]);
	return { ids: rows.map(({ id }) => other.get(id) ?? id) };
}

const swapped = ([first, second]: [Row, Row]) => ({ ids: [second.id, first.id] });

/** The input of a call that waits, and the items its sentence names. */
const CASES: Record<string, [input: () => unknown, ...named: string[]]> = {
	'answers.update': [
		() => ({ ...settings('answers', items.answer[0]), published: false }),
		'answer 1'
	],
	'answers.reorder': [
		() => ({ categoryId: items.answerCategory[0].id, ...swapped(items.answer) }),
		'answerCategory 1',
		'answer 1',
		'answer 2'
	],
	'answers.mark_reviewed': [() => versioned(items.answer[0]), 'answer 1'],
	'answers.set_auto_send': [() => ({ ...versioned(items.answer[0]), approved: true }), 'answer 1'],
	'answers.set_translations': [
		() => write(items.answer[0], { question: 'Neu', answer: 'Neu' }),
		'answer 1'
	],
	'answers.delete_translation': [() => removal(items.answer[0]), 'answer 1'],
	'answers.delete': [() => versioned(items.answer[0]), 'answer 1'],

	'controls.update': [
		() => ({ ...settings('controls', items.control[0]), published: false }),
		'control 1'
	],
	'controls.reorder': [
		() => ({ groupId: items.controlGroup[0].id, ...swapped(items.control) }),
		'controlGroup 1',
		'control 1',
		'control 2'
	],
	'controls.mark_reviewed': [() => versioned(items.control[0]), 'control 1'],
	'controls.set_translations': [() => write(items.control[0], { title: 'Neu' }), 'control 1'],
	'controls.delete_translation': [() => removal(items.control[0]), 'control 1'],
	'controls.delete': [() => versioned(items.control[0]), 'control 1'],

	'posture.update': [
		() => ({ ...settings('posture', items.posture[0]), published: false }),
		'posture 1'
	],
	'posture.reorder': [
		async () => {
			const rows = await asAdmin<Row[]>('posture.list', {});
			const ids = (published: boolean) =>
				rows.filter((row) => row.published === published).map((row) => row.id);
			return { shown: ids(true).reverse(), hidden: ids(false) };
		},
		'posture 1',
		'posture 2'
	],
	'posture.set_translations': [
		() => write(items.posture[0], { label: 'Neu', statement: 'Neu' }),
		'posture 1'
	],
	'posture.delete_translation': [() => removal(items.posture[0]), 'posture 1'],
	'posture.delete': [() => versioned(items.posture[0]), 'posture 1'],

	'documents.update': [
		() => ({ ...settings('documents', items.document[0]), tier: 'request' }),
		'document 1'
	],
	'documents.set_status': [
		() => ({ ...versioned(items.document[0]), status: 'archived' }),
		'document 1'
	],
	'documents.reorder': [
		() => ({ categoryId: items.documentCategory[0].id, ...swapped(items.document) }),
		'documentCategory 1',
		'document 1',
		'document 2'
	],
	'documents.pin': [
		() => ({ pinned: items.document.map((row) => row.id) }),
		'document 1',
		'document 2'
	],
	'documents.mark_reviewed': [() => versioned(items.document[0]), 'document 1'],
	'documents.set_translations': [() => write(items.document[0], { title: 'Neu' }), 'document 1'],
	'documents.delete_translation': [() => removal(items.document[0]), 'document 1'],
	'documents.upload_file': [
		async () => ({
			documentId: items.document[0].id,
			locale: 'de',
			filename: 'file.pdf',
			validFrom: null,
			validUntil: null,
			contentBase64: Buffer.from(await blankPdf()).toString('base64')
		}),
		'document 1'
	],
	'documents.delete_file': [
		() => ({ documentId: items.document[0].id, fileId: randomUUID() }),
		'document 1'
	],

	'updates.update': [() => ({ ...settings('updates', items.update), publishedAt: null }), 'update'],
	'updates.set_translations': [() => write(items.update, { title: 'Neu', body: 'Neu' }), 'update'],
	'updates.delete_translation': [() => removal(items.update), 'update'],
	'updates.delete': [() => versioned(items.update), 'update'],

	'agreements.update': [() => ({ ...versioned(items.agreement), slug: slug() }), 'agreement'],
	'agreements.set_translations': [() => write(items.agreement, { name: 'Neu' }), 'agreement'],
	'agreements.delete_translation': [() => removal(items.agreement), 'agreement'],
	'agreements.publish_version': [() => ({ versionId: versions.draft.id }), 'agreement'],
	'agreements.retire_version': [() => ({ versionId: versions.published.id }), 'agreement'],

	...Object.fromEntries(
		CATEGORIES.flatMap(([key, op]) => [
			[`${op}.update`, [() => write(items[key][0], { name: 'Neu' }), `${key} 1`]],
			[`${op}.reorder`, [() => exchanged(op, items[key]), `${key} 1`, `${key} 2`]],
			[`${op}.delete_translation`, [() => removal(items[key][0]), `${key} 1`]]
		])
	)
};

describe('what a request waiting for a person calls the items it is about', () => {
	it.each(Object.entries(CASES))('%s: each sentence in its own language', async (op, spec) => {
		const [input, ...named] = spec;
		const { db, schema } = await opsModules();
		const refusal = await caught<{ code: string; pendingActionId: string }>(
			run(op, await people.agentOf(admin), await input())
		);
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [row] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		const german = (row!.descriptions as Record<string, string>).de;
		for (const name of named) {
			expect(row!.description).toContain(`“EN ${name}”`);
			expect(row!.description).not.toContain(`DE ${name}`);
			expect(german).toContain(`„DE ${name}“`);
			expect(german).not.toContain(`EN ${name}`);
		}
	});

	it('covers every operation that names an item with a name per language', async () => {
		await opsModules();
		const { listOperations } = await import('../../src/lib/server/ops/registry');
		const elsewhere = /^(access_groups|certifications|subprocessors)\./;
		const names = listOperations()
			.filter((op) => op.describe && !elsewhere.test(op.name))
			.map((op) => op.name);
		expect(Object.keys(CASES).sort()).toEqual(names.sort());
	});
});
