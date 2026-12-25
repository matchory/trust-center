import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { blankPdf, pdfUnpackingTo } from '../helpers/pdf';
import { SeededRows, seedStaff } from '../setup/fixtures';

const LOCALES = ['de', 'en'];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: LOCALES.join(','),
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MAX_UPLOAD_MB: '1',
		MAX_PDF_PAGES: '3',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'version-page-refusals-'))
	});
});

const seeded = new SeededRows();
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const templates = await import('../../src/lib/server/nda/templates');
	return { db: getDb(), schema, templates };
}

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, staffId));
});

afterAll(async () => {
	const { db, schema } = await modules();
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function post(
	action: 'publish' | 'retire' | 'save' | 'removeTranslation' | 'import',
	templateId: string,
	versionId: string,
	fields: Record<string, string | File>
): Promise<unknown> {
	const { actions } =
		await import('../../src/routes/(admin)/admin/agreements/[id=uuid]/versions/[versionId=uuid]/+page.server');
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	const event = {
		...fakeRequestEvent({
			params: { id: templateId, versionId },
			locals: { staff: { id: staffId } } as never
		}),
		request: new Request('https://trust.example.com/', { method: 'POST', body })
	};
	try {
		return await (actions[action] as (event: unknown) => Promise<unknown>)(event);
	} catch (cause) {
		return cause;
	}
}

async function seedVersion(publish: boolean) {
	const { db, templates } = await modules();
	const templateId = await templates.createTemplate(db, {
		slug: `refusals-${randomUUID().slice(0, 8)}`
	});
	seeded.templates.push(templateId);
	const { versionId } = await templates.createVersion(db, templateId);
	for (const locale of LOCALES) {
		await templates.setVersionBody(db, versionId, locale, '# NDA\n\nBody.');
	}
	if (publish) await templates.publishVersion(db, versionId, LOCALES);
	return { templateId, versionId, updatedAt: (await versionRow(versionId)).updatedAt };
}

async function versionRow(versionId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select()
		.from(schema.ndaTemplateVersion)
		.where(eq(schema.ndaTemplateVersion.id, versionId));
	return row!;
}

async function bodiesOf(versionId: string) {
	const { db, schema } = await modules();
	const rows = await db
		.select()
		.from(schema.ndaTemplateBody)
		.where(eq(schema.ndaTemplateBody.versionId, versionId));
	return Object.fromEntries(rows.map((row) => [row.locale, row.bodyMd]));
}

async function events(action: string, versionId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, versionId)));
}

const STALE = '2020-01-01T00:00:00.000Z';

it('a publish from a page loaded before a change is refused as stale and publishes nothing', async () => {
	const { templateId, versionId } = await seedVersion(false);

	expect(await post('publish', templateId, versionId, { expectedUpdatedAt: STALE })).toMatchObject({
		status: 409,
		data: { field: 'expectedUpdatedAt', message: 'stale' }
	});
	expect((await versionRow(versionId)).effectiveFrom).toBeNull();
	expect(await events('nda_template_version.published', versionId)).toEqual([]);
});

it('a retire from a page loaded before a change is refused as stale and retires nothing', async () => {
	const { templateId, versionId } = await seedVersion(true);

	expect(await post('retire', templateId, versionId, { expectedUpdatedAt: STALE })).toMatchObject({
		status: 409,
		data: { field: 'expectedUpdatedAt', message: 'stale' }
	});
	expect((await versionRow(versionId)).retiredAt).toBeNull();
	expect(await events('nda_template_version.retired', versionId)).toEqual([]);
});

it('a publish with the version the page loaded goes through', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(false);

	expect(
		await post('publish', templateId, versionId, { expectedUpdatedAt: updatedAt.toISOString() })
	).toEqual({ saved: true });
	expect((await versionRow(versionId)).effectiveFrom).toBeInstanceOf(Date);
});

it('a text past the bound is refused on the body, naming its locale, and writes nothing', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(false);

	expect(
		await post('save', templateId, versionId, {
			expectedUpdatedAt: updatedAt.toISOString(),
			'body.de': '# NDA\n\nNeu.',
			'body.en': `# NDA\n\n${'x'.repeat(200_001)}`
		})
	).toMatchObject({ status: 400, data: { field: 'body', locale: 'en', message: 'too-long' } });
	expect(await events('nda_template_version.updated', versionId)).toEqual([]);
});

it('a stored text emptied in the editor is refused in its language, and writes nothing', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(false);

	expect(
		await post('save', templateId, versionId, {
			expectedUpdatedAt: updatedAt.toISOString(),
			'body.de': '# NDA\n\nNeu.',
			'body.en': ''
		})
	).toMatchObject({ status: 400, data: { field: 'body', locale: 'en', message: 'not-removable' } });
	expect(await bodiesOf(versionId)).toEqual({ de: '# NDA\n\nBody.', en: '# NDA\n\nBody.' });
	expect(await events('nda_template_version.updated', versionId)).toEqual([]);
});

it('a language the form does not post keeps its text', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(false);

	expect(
		await post('save', templateId, versionId, {
			expectedUpdatedAt: updatedAt.toISOString(),
			'body.de': '# NDA\n\nNeu.'
		})
	).toEqual({ saved: true });
	expect(await bodiesOf(versionId)).toEqual({ de: '# NDA\n\nNeu.', en: '# NDA\n\nBody.' });
});

it('a text posted for a published version is refused, and writes nothing', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(true);

	expect(
		await post('save', templateId, versionId, {
			expectedUpdatedAt: updatedAt.toISOString(),
			'body.de': '# NDA\n\nNeu.'
		})
	).toMatchObject({ status: 409, data: { field: 'body', message: 'published' } });
	expect(await bodiesOf(versionId)).toEqual({ de: '# NDA\n\nBody.', en: '# NDA\n\nBody.' });
	expect((await versionRow(versionId)).updatedAt).toEqual(updatedAt);
	expect(await events('nda_template_version.updated', versionId)).toEqual([]);
});

it('a removal posted for a published version is refused as published, and removes nothing', async () => {
	const { templateId, versionId, updatedAt } = await seedVersion(true);

	expect(
		await post('removeTranslation', templateId, versionId, {
			expectedUpdatedAt: updatedAt.toISOString(),
			locale: 'en'
		})
	).toMatchObject({ status: 409, data: { field: 'body', message: 'published' } });
	expect(await bodiesOf(versionId)).toEqual({ de: '# NDA\n\nBody.', en: '# NDA\n\nBody.' });
	expect(await events('nda_template_version.translation_removed', versionId)).toEqual([]);
});

it.each([
	['has too many pages', () => blankPdf(4), 'pages'],
	['cannot be read', async () => new TextEncoder().encode('no PDF'), 'unreadable'],
	['unpacks past the bound', async () => pdfUnpackingTo(5 * 1024 * 1024), 'unreadable'],
	['holds no text', () => blankPdf(3), 'no-text']
])('an import of a PDF that %s says so', async (_, file, message) => {
	const { templateId, versionId } = await seedVersion(false);
	const upload = new File([new Uint8Array(await file())], 'nda.pdf', { type: 'application/pdf' });

	expect(await post('import', templateId, versionId, { locale: 'de', file: upload })).toMatchObject(
		{ status: 400, data: { field: 'import', locale: 'de', message } }
	);
});
