import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pdfUnpackingTo } from '../helpers/pdf';
import { fakeRequestEvent } from '../helpers/request-event';
import { opsModules, caught, inConsole, trackPeople, type Actor } from '../helpers/ops';

vi.mock('../../src/lib/server/content/thumbnail', async (original) => {
	const actual = await original<typeof import('../../src/lib/server/content/thumbnail')>();
	return { ...actual, renderPdfThumbnail: vi.fn(actual.renderPdfThumbnail) };
});

vi.mock('../../src/lib/server/pdf/pool', async (original) => {
	const actual = await original<typeof import('../../src/lib/server/pdf/pool')>();
	return { ...actual, runPdfJob: vi.fn(actual.runPdfJob) };
});

let storageDir: string;
const people = trackPeople();
const MAX_PAGES = 3;

beforeAll(async () => {
	storageDir = await mkdtemp(join(tmpdir(), 'ops-document-files-'));
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MAX_UPLOAD_MB: '1',
		MAX_PDF_PAGES: String(MAX_PAGES),
		STORAGE_DIR: storageDir
	});
});

const documents: string[] = [];
const categories: string[] = [];

afterAll(async () => {
	const { db, schema } = await opsModules();
	// Documents first: they reference the categories.
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	}
	await people.release();
});

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await opsModules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

type AdminDocument = { id: string; slug: string; updatedAt: string };

async function newDocument(actor: Actor): Promise<AdminDocument> {
	const { db, schema } = await opsModules();
	const [category] = await db
		.insert(schema.documentCategory)
		.values({ slug: `ops-files-cat-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.documentCategory.id });
	categories.push(category!.id);
	const created = (await run('documents.create', actor, {
		slug: `ops-files-${randomUUID().slice(0, 8)}`,
		categoryId: category!.id,
		tier: 'request'
	})) as AdminDocument;
	documents.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await opsModules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function storedObjects(): Promise<number> {
	const entries = await readdir(storageDir, { recursive: true, withFileTypes: true });
	return entries.filter((entry) => entry.isFile()).length;
}

async function pdf(pages = 1): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let index = 0; index < pages; index += 1) doc.addPage();
	return doc.save();
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

async function stored(key: string): Promise<boolean> {
	return stat(join(storageDir, key)).then(
		() => true,
		() => false
	);
}

async function storageKeyOf(fileId: string): Promise<string> {
	const { db, schema } = await opsModules();
	const [row] = await db
		.select({ key: schema.documentFile.storageKey })
		.from(schema.documentFile)
		.where(eq(schema.documentFile.id, fileId));
	return row!.key;
}

/** A deferred trigger, so every statement, the audit event included, has run when COMMIT refuses. */
async function failingCommit(
	table: 'document' | 'document_file',
	id: string,
	body: () => Promise<unknown>
) {
	const { db } = await opsModules();
	const name = `refuse_commit_${randomUUID().replaceAll('-', '')}`;
	await db.execute(
		sql.raw(`
			CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS
			$$ BEGIN RAISE EXCEPTION 'commit refused'; END $$;
			CREATE CONSTRAINT TRIGGER ${name} AFTER DELETE ON ${table}
			DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW WHEN (OLD.id = '${id}') EXECUTE FUNCTION ${name}()
		`)
	);
	try {
		return await caught(body());
	} finally {
		await db.execute(sql.raw(`DROP TRIGGER ${name} ON ${table}; DROP FUNCTION ${name}()`));
	}
}

describe('document file operations', () => {
	it('upload_file stores the bytes and logs document_file.uploaded naming the agent', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const bytes = await pdf(2);

		const before = await storedObjects();
		const result = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'en',
			filename: '../../etc/report.pdf',
			contentBase64: base64(bytes),
			validFrom: '2026-01-01',
			validUntil: null
		})) as { fileId: string; version: number; sizeBytes: number; pageCount: number };

		expect(result).toEqual({
			fileId: expect.any(String),
			version: 1,
			sizeBytes: bytes.length,
			pageCount: 2
		});
		expect(await storedObjects()).toBe(before + 2);

		const { db, schema } = await opsModules();
		const [row] = await db
			.select()
			.from(schema.documentFile)
			.where(eq(schema.documentFile.id, result.fileId));
		expect(row).toMatchObject({
			documentId: created.id,
			locale: 'en',
			filename: 'report.pdf',
			contentType: 'application/pdf',
			isCurrent: true,
			uploadedByStaffId: id,
			pageCount: 2
		});
		expect(row!.validFrom).toEqual(new Date('2026-01-01'));

		const [event] = await events('document_file.uploaded', result.fileId);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			actorClientHost: 'agent.example',
			meta: {
				documentId: created.id,
				locale: 'en',
				sha256: row!.sha256,
				filename: 'report.pdf'
			}
		});

		const second = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'en',
			filename: 'report.pdf',
			contentBase64: base64(bytes),
			validFrom: null,
			validUntil: null
		})) as { version: number };
		expect(second.version).toBe(2);
	});

	it('an agent’s upload to a published document waits for confirmation, then runs as confirmed', async () => {
		const { db, schema, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		});

		const before = await storedObjects();
		const refusal = (await caught(
			run('documents.upload_file', agent, {
				documentId: created.id,
				locale: 'en',
				filename: 'a” b\n\u202ec.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');
		expect(await storedObjects()).toBe(before);
		const [pending] = await db
			.select({
				descriptions: schema.pendingAction.descriptions,
				description: schema.pendingAction.description
			})
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending!.description).toBe(
			`Upload “a" b c.pdf” as the new en file of the published document ${created.slug}`
		);
		expect(pending!.descriptions.de).toContain('„a" b c.pdf“ als neue Datei hochladen');

		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		expect(await storedObjects()).toBe(before + 2);
		const [file] = await db
			.select({ id: schema.documentFile.id })
			.from(schema.documentFile)
			.where(eq(schema.documentFile.documentId, created.id));
		const [event] = await events('document_file.uploaded', file!.id);
		expect(event).toMatchObject({
			actorGrantId: agent.via.grantId,
			meta: { confirmedVia: 'console' }
		});
		const [decided] = await db
			.select({ input: schema.pendingAction.input })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(decided!.input).toEqual({});
	});

	// Lock order is person, then pending action, as in a refused sign-in: the file insert key-share
	// locks the person, so confirming must lock them before it claims the action.
	it('confirming an upload while a refused sign-in ends the agent does not deadlock', async () => {
		const { db, schema, confirmPendingAction } = await opsModules();
		const { revokeStaffGrants } = await import('../../src/lib/server/oauth/grants');
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		});
		const { pendingActionId } = (await caught(
			run('documents.upload_file', agent, {
				documentId: created.id,
				locale: 'en',
				filename: 'report.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})
		)) as { pendingActionId: string };

		let claimed!: () => void;
		const hasClaimed = new Promise<void>((resolve) => (claimed = resolve));
		const pausing = new Proxy(db, {
			get(inner, property) {
				const value = Reflect.get(inner, property, inner);
				if (property !== 'transaction') {
					return typeof value === 'function' ? value.bind(inner) : value;
				}
				return (body: (tx: typeof db) => Promise<unknown>) =>
					inner.transaction((tx) =>
						body(
							new Proxy(tx as unknown as typeof db, {
								get(txInner, txProperty) {
									const member = Reflect.get(txInner, txProperty, txInner);
									if (txProperty !== 'update') {
										return typeof member === 'function' ? member.bind(txInner) : member;
									}
									return (table: Parameters<typeof db.update>[0]) => {
										const builder = txInner.update(table);
										if (table !== schema.pendingAction) return builder;
										const set = builder.set.bind(builder);
										builder.set = ((values: never) => {
											const where = set(values);
											const run = where.where.bind(where);
											where.where = ((condition: never) => {
												const query = run(condition);
												const returning = query.returning.bind(query);
												query.returning = (() =>
													returning().then(async (rows: unknown) => {
														claimed();
														await new Promise((resolve) => setTimeout(resolve, 400));
														return rows;
													})) as never;
												return query;
											}) as never;
											return where;
										}) as never;
										return builder;
									};
								}
							})
						)
					);
			}
		});

		const confirming = confirmPendingAction(pausing, {
			id: pendingActionId,
			staffId: id,
			via: 'console'
		});
		// With the person held first, the claim may only come after the refusal below.
		await Promise.race([hasClaimed, new Promise((resolve) => setTimeout(resolve, 200))]);
		const refusing = db.transaction(async (tx) => {
			await tx
				.select({ id: schema.staffUser.id })
				.from(schema.staffUser)
				.where(eq(schema.staffUser.id, id))
				.for('update');
			await tx
				.update(schema.staffUser)
				.set({ lastLoginAt: null })
				.where(eq(schema.staffUser.id, id));
			await revokeStaffGrants(tx as unknown as typeof db, { staffId: id, reason: 'no_role' });
		});

		const [confirmed, refused] = await Promise.allSettled([confirming, refusing]);
		const deadlocked = (result: PromiseSettledResult<unknown>) =>
			result.status === 'rejected' &&
			/deadlock|40P01/.test(String((result.reason as Error).cause ?? result.reason));
		expect(deadlocked(confirmed)).toBe(false);
		expect(deadlocked(refused)).toBe(false);
		expect(refused.status).toBe('fulfilled');
		expect(confirmed).toMatchObject({ status: 'fulfilled', value: { outcome: 'confirmed' } });
		const [grant] = await db
			.select({ revokedAt: schema.oauthGrant.revokedAt })
			.from(schema.oauthGrant)
			.where(eq(schema.oauthGrant.id, agent.via.grantId));
		expect(grant!.revokedAt).not.toBeNull();
	});

	it('invalid base64, a non-PDF and a PDF over MAX_PDF_PAGES are invalid on contentBase64 and store nothing', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const attempt = (contentBase64: string) =>
			caught(
				run('documents.upload_file', agent, {
					documentId: created.id,
					locale: 'en',
					filename: 'a.pdf',
					contentBase64,
					validFrom: null,
					validUntil: null
				})
			);

		const before = await storedObjects();
		for (const content of [
			'not base64 at all!',
			base64(new TextEncoder().encode('plain text, not a PDF')),
			base64(await pdf(MAX_PAGES + 1))
		]) {
			expect(await attempt(content)).toMatchObject({ code: 'invalid', field: 'contentBase64' });
		}
		expect(await attempt(base64(await pdf(MAX_PAGES + 1)))).toMatchObject({
			detail: `PDF has too many pages: ${MAX_PAGES + 1}, limit ${MAX_PAGES}.`
		});
		expect(await storedObjects()).toBe(before);

		const { db, schema } = await opsModules();
		expect(
			await db
				.select()
				.from(schema.documentFile)
				.where(eq(schema.documentFile.documentId, created.id))
		).toHaveLength(0);
	});

	it('decoded bytes over maxUploadBytes are invalid even when the base64 length is under it', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const limit = 1024 * 1024;
		const attempt = (bytes: Uint8Array) =>
			run('documents.upload_file', agent, {
				documentId: created.id,
				locale: 'en',
				filename: 'a.pdf',
				contentBase64: base64(bytes),
				validFrom: null,
				validUntil: null
			});
		// Trailing bytes after %%EOF leave the PDF readable, so the size alone decides.
		const small = await pdf();
		const over = new Uint8Array(limit + 1);
		over.set(small);

		const before = await storedObjects();
		expect(await caught(attempt(over))).toMatchObject({
			code: 'invalid',
			field: 'contentBase64',
			detail: `File is too large: ${limit + 1} bytes, limit ${limit} bytes.`
		});
		expect(await storedObjects()).toBe(before);

		const under = new Uint8Array(limit - 1);
		under.set(small);
		expect(base64(under).length).toBeGreaterThan(limit);
		expect(await attempt(under)).toMatchObject({ version: 1 });
	});

	it('an upload to a missing document is not_found and leaves no stored object', async () => {
		const id = await people.person();
		const before = await storedObjects();
		const cause = await caught(
			run('documents.upload_file', inConsole(id), {
				documentId: randomUUID(),
				locale: 'en',
				filename: 'a.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})
		);
		expect(cause).toMatchObject({ code: 'not_found' });
		expect(await storedObjects()).toBe(before);
	});

	it('an upload in a locale that is not enabled is invalid on locale and stores nothing', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const before = await storedObjects();
		const cause = await caught(
			run('documents.upload_file', inConsole(id), {
				documentId: created.id,
				locale: 'fr',
				filename: 'a.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})
		);
		expect(cause).toMatchObject({ code: 'invalid', field: 'locale' });
		expect(await storedObjects()).toBe(before);
	});

	async function publishedDocument() {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const published = (await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		})) as AdminDocument & { categoryId: string };
		return { id, agent, published };
	}

	async function waitingFor(grantId: string) {
		const { db, schema } = await opsModules();
		return db.select().from(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	}

	it('an upload to a published document that would be refused creates no pending action', async () => {
		const { agent, published } = await publishedDocument();
		const attempt = (overrides: Record<string, unknown>) =>
			caught(
				run('documents.upload_file', agent, {
					documentId: published.id,
					locale: 'en',
					filename: 'a.pdf',
					contentBase64: base64(new Uint8Array([1])),
					validFrom: null,
					validUntil: null,
					...overrides
				})
			);
		const over = new Uint8Array(1024 * 1024 + 1);
		over.set(await pdf());

		for (const content of [
			base64(new TextEncoder().encode('plain text, not a PDF')),
			base64(await pdf(MAX_PAGES + 1)),
			base64(over)
		]) {
			expect(await attempt({ contentBase64: content })).toMatchObject({
				code: 'invalid',
				field: 'contentBase64'
			});
		}
		expect(
			await attempt({ contentBase64: base64(await pdf()), locale: 'x'.repeat(5_000) })
		).toMatchObject({ code: 'invalid', field: 'locale', detail: 'not an enabled locale' });
		expect(await waitingFor(agent.via.grantId)).toHaveLength(0);

		expect(await attempt({ contentBase64: base64(await pdf()) })).toMatchObject({
			code: 'confirmation_required'
		});
		expect(await waitingFor(agent.via.grantId)).toHaveLength(1);
	});

	it('a pending upload fails as stale once the document changed, and stores nothing', async () => {
		const { confirmPendingAction, db } = await opsModules();
		const { id, agent, published } = await publishedDocument();
		const rename = (from: AdminDocument, slug: string) =>
			run('documents.update', agent, {
				id: published.id,
				expectedUpdatedAt: from.updatedAt,
				slug,
				categoryId: published.categoryId,
				tier: 'request',
				groupIds: [],
				ownerStaffId: null,
				reviewIntervalDays: null
			}) as Promise<AdminDocument>;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = await rename(published, junk);

		const upload = async (expectedUpdatedAt: string) =>
			run('documents.upload_file', agent, {
				documentId: published.id,
				locale: 'en',
				filename: 'a.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null,
				expectedUpdatedAt
			});
		expect(await caught(upload('2999-01-01T00:00:00.000Z'))).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt'
		});
		const refusal = (await caught(upload(renamed.updatedAt))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await waitingFor(agent.via.grantId);
		expect(waiting).toMatchObject({
			description: `Upload “a.pdf” as the new en file of the published document ${junk}`,
			input: { expectedUpdatedAt: renamed.updatedAt }
		});

		await rename(renamed, published.slug);

		const before = await storedObjects();
		expect(
			await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
		).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await storedObjects()).toBe(before);
		expect(
			((await run('documents.get', agent, { id: published.id })) as { files: unknown[] }).files
		).toHaveLength(0);
	});

	it('upload_file stores the first page as a thumbnail, and delete_file removes it with the file', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const { fileId } = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		const { db, schema } = await opsModules();
		const [row] = await db
			.select({ key: schema.documentFile.thumbnailKey })
			.from(schema.documentFile)
			.where(eq(schema.documentFile.id, fileId));
		const image = await readFile(join(storageDir, row!.key!));
		expect(image.subarray(8, 12).toString()).toBe('WEBP');

		const { getDocumentForAdmin } = await import('../../src/lib/server/content/documents');
		expect((await getDocumentForAdmin(db, created.id))!.files).toMatchObject([
			{ id: fileId, hasThumbnail: true }
		]);

		await run('documents.delete_file', inConsole(id), { documentId: created.id, fileId });
		expect(await stored(row!.key!)).toBe(false);
	});

	it('upload_file keeps a file that would unpack past the bound when drawn, and draws none of it', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const { renderPdfThumbnail } = await import('../../src/lib/server/content/thumbnail');
		vi.mocked(renderPdfThumbnail).mockClear();

		const { fileId } = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(pdfUnpackingTo(5 * 1024 * 1024)),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		const { db } = await opsModules();
		const { getDocumentForAdmin } = await import('../../src/lib/server/content/documents');
		expect((await getDocumentForAdmin(db, created.id))!.files).toMatchObject([
			{ id: fileId, hasThumbnail: false }
		]);
		expect(renderPdfThumbnail).not.toHaveBeenCalled();
	});

	it('upload_file fails as a fault, not as a refused file, when the PDF worker does, and stores nothing', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const { PdfWorkerFailed, runPdfJob } = await import('../../src/lib/server/pdf/pool');
		const before = await storedObjects();

		for (const actor of [agent, inConsole(id)]) {
			const failed = new PdfWorkerFailed('The PDF worker crashed.');
			vi.mocked(runPdfJob).mockRejectedValueOnce(failed);
			const upload = run('documents.upload_file', actor, {
				documentId: created.id,
				locale: 'de',
				filename: 'a.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			});
			expect(await caught(upload)).toBe(failed);
		}
		expect(await storedObjects()).toBe(before);
	});

	it('the console form says why a file was refused, and checks it once', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const { runPdfJob } = await import('../../src/lib/server/pdf/pool');
		const { actions } =
			await import('../../src/routes/(admin)/admin/documents/[id=uuid]/+page.server');
		const submit = (bytes: Uint8Array) => {
			const form = new FormData();
			form.set('locale', 'de');
			form.set('file', new File([new Uint8Array(bytes)], 'a.pdf', { type: 'application/pdf' }));
			const event = fakeRequestEvent({
				params: { id: created.id },
				locals: { staff: { id }, locale: 'en' } as never
			});
			const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
			return (actions.uploadFile as (event: unknown) => Promise<unknown>)({ ...event, request });
		};
		const refused = (message: string) => ({
			status: 400,
			data: { field: 'file', locale: 'de', message }
		});

		vi.mocked(runPdfJob).mockClear();
		expect(await submit(await pdf(MAX_PAGES + 1))).toMatchObject(refused('pages'));
		expect(await submit(new TextEncoder().encode('no PDF'))).toMatchObject(refused('unreadable'));
		expect(runPdfJob).toHaveBeenCalledTimes(2);
		expect(await submit(await pdf())).toEqual({ saved: true });
	});

	it('upload_file does not hold the document’s row while it draws', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const { db, schema } = await opsModules();
		const { renderPdfThumbnail } = await import('../../src/lib/server/content/thumbnail');
		const locked: string[] = [];
		vi.mocked(renderPdfThumbnail).mockImplementationOnce(async () => {
			const rows = await db
				.select({ id: schema.document.id })
				.from(schema.document)
				.where(eq(schema.document.id, created.id))
				.for('update', { noWait: true });
			locked.push(...rows.map((row) => row.id));
			return null;
		});

		await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		});
		expect(locked).toEqual([created.id]);
	});

	it('upload_file keeps the document when the store refuses its thumbnail', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const { getStorage } = await import('../../src/lib/server/storage');
		const storage = getStorage();
		const put = storage.put.bind(storage);
		const refusing = vi.spyOn(storage, 'put').mockImplementation(async (key, data) => {
			if (Buffer.from(data.subarray(0, 4)).toString() === 'RIFF') throw new Error('503');
			return put(key, data);
		});
		try {
			const { fileId } = (await run('documents.upload_file', inConsole(id), {
				documentId: created.id,
				locale: 'de',
				filename: 'a.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})) as { fileId: string };
			expect(refusing).toHaveBeenCalledTimes(2);
			expect(await stored(await storageKeyOf(fileId))).toBe(true);

			const { db } = await opsModules();
			const { getDocumentForAdmin } = await import('../../src/lib/server/content/documents');
			expect((await getDocumentForAdmin(db, created.id))!.files).toMatchObject([
				{ id: fileId, hasThumbnail: false }
			]);
		} finally {
			refusing.mockRestore();
		}
	});

	it('deleting a document removes its files’ thumbnails', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		});
		const before = await storedObjects();
		await run('documents.delete', inConsole(id), { id: created.id });
		expect(await storedObjects()).toBe(before - 2);
	});

	it('delete_file removes the row and the object; a file of another document is not_found', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const other = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		const before = await storedObjects();
		expect(
			await caught(
				run('documents.delete_file', agent, { documentId: other.id, fileId: uploaded.fileId })
			)
		).toMatchObject({ code: 'not_found' });
		expect(await storedObjects()).toBe(before);

		expect(
			await run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		).toEqual({ deleted: true });
		expect(await storedObjects()).toBe(before - 2);
		const [event] = await events('document_file.deleted', uploaded.fileId);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { documentId: created.id }
		});
	});

	it('delete_file on a published document through an agent needs confirmation', async () => {
		const { confirmPendingAction, db, schema } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const read = (await run('documents.get', agent, { id: created.id })) as AdminDocument;
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: read.updatedAt,
			status: 'published'
		});

		const before = await storedObjects();
		const refusal = (await caught(
			run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');
		expect(await storedObjects()).toBe(before);
		const [pending] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending!.description).toBe(
			`Delete the current de file (version 1) of the published document ${created.slug}`
		);

		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		expect(await storedObjects()).toBe(before - 2);
		const [event] = await events('document_file.deleted', uploaded.fileId);
		expect(event!.meta).toMatchObject({ documentId: created.id, confirmedVia: 'console' });
	});

	it('a pending delete_file fails as stale once the document changed, and deletes nothing', async () => {
		const { confirmPendingAction, db, schema } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const current = (await run('documents.get', inConsole(id), {
			id: created.id
		})) as AdminDocument;
		const published = (await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: current.updatedAt,
			status: 'published'
		})) as AdminDocument & { categoryId: string };
		const rename = (from: AdminDocument, slug: string) =>
			run('documents.update', agent, {
				id: created.id,
				expectedUpdatedAt: from.updatedAt,
				slug,
				categoryId: published.categoryId,
				tier: 'request',
				groupIds: [],
				ownerStaffId: null,
				reviewIntervalDays: null
			}) as Promise<AdminDocument>;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = await rename(published, junk);

		expect(
			await caught(
				run('documents.delete_file', agent, {
					documentId: created.id,
					fileId: uploaded.fileId,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(
			run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the current de file (version 1) of the published document ${junk}`,
			input: { fileId: uploaded.fileId, expectedUpdatedAt: renamed.updatedAt }
		});

		await rename(renamed, created.slug);

		const before = await storedObjects();
		const result = await confirmPendingAction(db, {
			id: waiting!.id,
			staffId: id,
			via: 'console'
		});
		expect(result).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await storedObjects()).toBe(before);
		expect(await events('document_file.deleted', uploaded.fileId)).toHaveLength(0);
	});

	it('a pending publish fails as stale once a file was uploaded, and the document stays a draft', async () => {
		const { confirmPendingAction, db } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const upload = async (filename: string) =>
			run('documents.upload_file', agent, {
				documentId: created.id,
				locale: 'de',
				filename,
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			});
		await upload('v1.pdf');
		const read = (await run('documents.get', agent, { id: created.id })) as AdminDocument;
		const refusal = (await caught(
			run('documents.set_status', agent, {
				id: created.id,
				expectedUpdatedAt: read.updatedAt,
				status: 'published'
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');

		await upload('v2.pdf');

		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(result).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await run('documents.get', agent, { id: created.id })).toMatchObject({
			status: 'draft'
		});
		expect(await events('document.published', created.id)).toHaveLength(0);
	});

	it('a pending publish fails as stale once a file was deleted, and the document stays a draft', async () => {
		const { confirmPendingAction, db } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'de',
			filename: 'v1.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const read = (await run('documents.get', agent, { id: created.id })) as AdminDocument;
		const refusal = (await caught(
			run('documents.set_status', agent, {
				id: created.id,
				expectedUpdatedAt: read.updatedAt,
				status: 'published'
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');

		expect(
			await run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		).toEqual({ deleted: true });

		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(result).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await run('documents.get', agent, { id: created.id })).toMatchObject({
			status: 'draft'
		});
		expect(await events('document.published', created.id)).toHaveLength(0);
	});

	it('the console form deleting a file that is already gone answers saved, and records one event', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		const { actions } =
			await import('../../src/routes/(admin)/admin/documents/[id=uuid]/+page.server');
		const submit = () => {
			const form = new FormData();
			form.set('fileId', uploaded.fileId);
			const event = fakeRequestEvent({
				params: { id: created.id },
				locals: { staff: { id }, locale: 'en' } as never
			});
			const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
			return (actions.deleteFile as (event: unknown) => Promise<unknown>)({ ...event, request });
		};

		expect(await submit()).toEqual({ saved: true });
		expect(await submit()).toEqual({ saved: true });
		expect(await events('document_file.deleted', uploaded.fileId)).toHaveLength(1);
	});

	it('a delete_file whose transaction fails at commit keeps the row and the object', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const key = await storageKeyOf(uploaded.fileId);

		const refusal = await failingCommit('document_file', uploaded.fileId, () =>
			run('documents.delete_file', inConsole(id), {
				documentId: created.id,
				fileId: uploaded.fileId
			})
		);
		expect(String(refusal)).toMatch(/commit refused|Failed query/);
		expect(await storageKeyOf(uploaded.fileId)).toBe(key);
		expect(await stored(key)).toBe(true);
		expect(await events('document_file.deleted', uploaded.fileId)).toHaveLength(0);

		expect(
			await run('documents.delete_file', inConsole(id), {
				documentId: created.id,
				fileId: uploaded.fileId
			})
		).toEqual({ deleted: true });
		expect(await stored(key)).toBe(false);
	});

	it('a document delete whose transaction fails at commit keeps the document and its objects', async () => {
		const id = await people.person();
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const key = await storageKeyOf(uploaded.fileId);

		const refusal = await failingCommit('document', created.id, () =>
			run('documents.delete', inConsole(id), { id: created.id })
		);
		expect(String(refusal)).toMatch(/commit refused|Failed query/);
		expect(await storageKeyOf(uploaded.fileId)).toBe(key);
		expect(await stored(key)).toBe(true);

		expect(await run('documents.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await stored(key)).toBe(false);
	});

	it('a confirmed delete_file whose confirmation fails at commit keeps the row and the object', async () => {
		const { confirmPendingAction, db } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		const read = (await run('documents.get', agent, { id: created.id })) as AdminDocument;
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: read.updatedAt,
			status: 'published'
		});
		const key = await storageKeyOf(uploaded.fileId);
		const { pendingActionId } = (await caught(
			run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		)) as { pendingActionId: string };

		const refusal = await failingCommit('document_file', uploaded.fileId, () =>
			confirmPendingAction(db, {
				id: pendingActionId,
				staffId: id,
				via: 'console'
			})
		);
		expect(String(refusal)).toMatch(/commit refused|Failed query/);
		expect(await storageKeyOf(uploaded.fileId)).toBe(key);
		expect(await stored(key)).toBe(true);

		expect(
			await confirmPendingAction(db, {
				id: pendingActionId,
				staffId: id,
				via: 'console'
			})
		).toEqual({ outcome: 'confirmed' });
		expect(await stored(key)).toBe(false);
	});
});
