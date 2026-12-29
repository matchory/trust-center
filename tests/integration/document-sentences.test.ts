import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caught, inConsole, opsModules, trackPeople } from '../helpers/ops';
import { blankPdf } from '../helpers/pdf';

type Row = Record<string, unknown> & { id: string; slug: string; updatedAt: string };

const people = trackPeople();
const documents: string[] = [];
const groups: string[] = [];
let admin: string;
let agent: Awaited<ReturnType<typeof people.agentOf>>;
let category: string;

async function run<T = Row>(name: string, actor: unknown, input: unknown): Promise<T> {
	const { getOperation, runOperation } = await opsModules();
	return runOperation(getOperation(name)!, actor as typeof agent, input, {
		locale: 'en'
	}) as Promise<T>;
}

const asAdmin = <T = Row>(name: string, input: unknown) => run<T>(name, inConsole(admin), input);

const newSlug = () => `sentence-${randomUUID().slice(0, 8)}`;

const versioned = ({ id, updatedAt }: Row) => ({ id, expectedUpdatedAt: updatedAt });

const get = (id: string) => asAdmin('documents.get', { id });

const settings = async (id: string) => {
	const row = await get(id);
	const { slug, categoryId, tier, groupIds, ownerStaffId, reviewIntervalDays } = row;
	return {
		...versioned(row),
		...{ slug, categoryId, tier, groupIds, ownerStaffId, reviewIntervalDays }
	};
};

async function newDocument(by: unknown = inConsole(admin), title = 'Report'): Promise<Row> {
	const row = await run('documents.create', by, {
		slug: newSlug(),
		categoryId: category,
		tier: 'request',
		translations: { en: { title: `EN ${title}` }, de: { title: `DE ${title}` } }
	});
	documents.push(row.id);
	return row;
}

async function live(title?: string): Promise<Row> {
	const row = await newDocument(undefined, title);
	return asAdmin('documents.set_status', { ...versioned(row), status: 'published' });
}

async function newGroup(documentIds: string[] = []): Promise<Row> {
	const group = await asAdmin('access_groups.create', {
		translations: { en: { name: `Group ${randomUUID().slice(0, 8)}` } }
	});
	groups.push(group.id);
	return asAdmin('access_groups.change_documents', {
		...versioned(group),
		add: documentIds,
		remove: []
	});
}

async function asked(op: string, input: unknown) {
	const { db, schema } = await opsModules();
	const refusal = await caught<{ code: string; pendingActionId: string }>(run(op, agent, input));
	expect(refusal).toMatchObject({ code: 'confirmation_required' });
	const [row] = await db
		.select()
		.from(schema.pendingAction)
		.where(eq(schema.pendingAction.id, refusal.pendingActionId));
	return { id: row!.id, en: row!.description, de: row!.descriptions.de! };
}

async function review(on: boolean) {
	const { db } = await opsModules();
	const { REVIEW_TYPES, setReviewedTypes } = await import('../../src/lib/server/ops/review');
	await setReviewedTypes(db, on ? REVIEW_TYPES : []);
}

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'document-sentences-'))
	});
	await review(true);
	admin = await people.person('admin');
	agent = await people.agentOf(admin);
	category = (
		await asAdmin('document_categories.create', {
			slug: newSlug(),
			translations: { en: { name: 'Reports' }, de: { name: 'Berichte' } }
		})
	).id;
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	const { REVIEW_SETTING_KEY } = await import('../../src/lib/server/ops/review');
	await db.delete(schema.setting).where(eq(schema.setting.key, REVIEW_SETTING_KEY));
	await db.delete(schema.accessGroup).where(inArray(schema.accessGroup.id, groups));
	await db.delete(schema.document).where(inArray(schema.document.id, documents));
	await db.delete(schema.documentCategory).where(eq(schema.documentCategory.id, category));
	await people.release();
});

const CASES: Record<string, (row: Row) => unknown> = {
	'documents.update': async (row) => ({ ...(await settings(row.id)), tier: 'nda' }),
	'documents.set_status': (row) => ({ ...versioned(row), status: 'draft' }),
	'documents.set_translations': (row) => ({
		...versioned(row),
		translations: { en: { title: 'EN Report', summary: 'New' } }
	}),
	'documents.delete_translation': (row) => ({ ...versioned(row), locale: 'de' }),
	'documents.mark_reviewed': versioned,
	'documents.upload_file': async (row) => ({
		documentId: row.id,
		locale: 'de',
		filename: 'file.pdf',
		validFrom: null,
		validUntil: null,
		contentBase64: Buffer.from(await blankPdf()).toString('base64')
	}),
	'documents.delete_file': (row) => ({ documentId: row.id, fileId: randomUUID() }),
	'documents.reorder': async (row) => {
		const rows = await asAdmin<Row[]>('documents.list', {});
		const ids = rows.filter((other) => other.categoryId === category).map((other) => other.id);
		return { categoryId: category, ids: [row.id, ...ids.filter((id) => id !== row.id)] };
	},
	'documents.pin': (row) => ({ pinned: [row.id] }),
	'access_groups.change_documents': async (row) => ({
		...versioned(await newGroup()),
		add: [row.id],
		remove: []
	}),
	'access_groups.delete': async (row) => ({ id: (await newGroup([row.id])).id })
};

describe('a request about a document names its slug beside its title', () => {
	it.each(Object.entries(CASES))('%s', async (op, input) => {
		await live('First');
		const row = await live();
		const { en, de } = await asked(op, await input(row));
		expect(en).toContain(`“EN Report” [${row.slug}]`);
		expect(de).toContain(`„DE Report“ [${row.slug}]`);
	});

	it('covers every operation whose sentence names a document', async () => {
		const { listOperations } = await import('../../src/lib/server/ops/registry');
		const names = listOperations()
			.filter((op) => op.describe && op.name.startsWith('documents.'))
			.map((op) => op.name);
		expect(
			Object.keys(CASES)
				.filter((name) => name.startsWith('documents.'))
				.sort()
		).toEqual(names.sort());
	});
});
