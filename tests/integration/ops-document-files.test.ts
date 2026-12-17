import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The document file operations (operations spec §Operations): an agent sends
 * a file as base64, and what it stores, records and refuses is what the
 * console's upload does.
 */
let storageDir: string;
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

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, getOperation, runOperation, confirmPendingAction };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const documents: string[] = [];
const categories: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Documents first: they reference the categories, and their files cascade.
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	}
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function person(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	return id;
}

async function agentOf(staffId: string) {
	const { db, schema } = await modules();
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clients.push(client!.id);
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grants.push(grant!.id);
	return {
		kind: 'staff' as const,
		staffId,
		via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
	};
}

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agentOf>>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

type AdminDocument = { id: string; slug: string; updatedAt: string };

async function newDocument(actor: Actor): Promise<AdminDocument> {
	const { db, schema } = await modules();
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
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

/** Every object under STORAGE_DIR, which is what "stores nothing" counts. */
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

/** Whether the object under `key` is still in STORAGE_DIR. */
async function stored(key: string): Promise<boolean> {
	return stat(join(storageDir, key)).then(
		() => true,
		() => false
	);
}

async function storageKeyOf(fileId: string): Promise<string> {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ key: schema.documentFile.storageKey })
		.from(schema.documentFile)
		.where(eq(schema.documentFile.id, fileId));
	return row!.key;
}

/**
 * Runs `body` while deleting the row of `table` whose id is `id` fails at
 * COMMIT: a deferred constraint trigger, so every statement of the
 * transaction, the audit event included, has run when it refuses.
 */
async function failingCommit(
	table: 'document' | 'document_file',
	id: string,
	body: () => Promise<unknown>
) {
	const { db } = await modules();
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
		const id = await person();
		const agent = await agentOf(id);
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
		expect(await storedObjects()).toBe(before + 1);

		const { db, schema } = await modules();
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

	// A new current file is what a published document's readers download: an
	// agent's waits for its person, and the pending action does not keep the
	// file once it is decided.
	it('an agent’s upload to a published document waits for confirmation, then runs as confirmed', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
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
				filename: 'report.pdf',
				contentBase64: base64(await pdf()),
				validFrom: null,
				validUntil: null
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');
		expect(await storedObjects()).toBe(before);
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending!.description).toBe(
			`Upload report.pdf as the new en file of the published document ${created.slug}`
		);

		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		expect(await storedObjects()).toBe(before + 1);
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

	// The file row names its uploader, so its insert takes a key-share lock on
	// the person's row. A refused sign-in locks that row and then waits on the
	// pending action this confirmation has claimed: the confirmation must hold
	// the person first, or the two wait on each other.
	it('confirming an upload while a refused sign-in ends the agent does not deadlock', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const { revokeStaffGrants } = await import('../../src/lib/server/oauth/grants');
		const id = await person();
		const agent = await agentOf(id);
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

		// The confirmation, paused for a moment once it has claimed the action.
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
		// Not awaited before the race: with the person held first, the claim may
		// only come once the refusal below has committed, and then it finds the
		// grant revoked.
		await Promise.race([hasClaimed, new Promise((resolve) => setTimeout(resolve, 200))]);
		// What a refused sign-in commits (the callback's `refuseAgents`).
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
		const id = await person();
		const agent = await agentOf(id);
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

		const { db, schema } = await modules();
		expect(
			await db
				.select()
				.from(schema.documentFile)
				.where(eq(schema.documentFile.documentId, created.id))
		).toHaveLength(0);
	});

	it('decoded bytes over maxUploadBytes are invalid even when the base64 length is under it', async () => {
		const id = await person();
		const agent = await agentOf(id);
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

		// Under the limit once decoded, though its base64 text is longer than the limit.
		const under = new Uint8Array(limit - 1);
		under.set(small);
		expect(base64(under).length).toBeGreaterThan(limit);
		expect(await attempt(under)).toMatchObject({ version: 1 });
	});

	it('an upload to a missing document is not_found and leaves no stored object', async () => {
		const id = await person();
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
		const id = await person();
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

	/** A published document and the agent of the person who published it. */
	async function publishedDocument() {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const published = (await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		})) as AdminDocument & { categoryId: string };
		return { id, agent, published };
	}

	async function waitingFor(grantId: string) {
		const { db, schema } = await modules();
		return db.select().from(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	}

	// A pending action stores its input, so what an upload would be refused for
	// is refused before one is created: otherwise the table keeps any bytes an
	// agent sends to a published document, whatever they are.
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
		// Nor does a locale reach a description before it is known to be one.
		expect(
			await attempt({ contentBase64: base64(await pdf()), locale: 'x'.repeat(5_000) })
		).toMatchObject({ code: 'invalid', field: 'locale', detail: 'not an enabled locale' });
		expect(await waitingFor(agent.via.grantId)).toHaveLength(0);

		// One that would be stored does wait.
		expect(await attempt({ contentBase64: base64(await pdf()) })).toMatchObject({
			code: 'confirmation_required'
		});
		expect(await waitingFor(agent.via.grantId)).toHaveLength(1);
	});

	// The description names the document by the slug read when the agent asked
	// (see controls.delete).
	it('a pending upload fails as stale once the document changed, and stores nothing', async () => {
		const { confirmPendingAction, db } = await modules();
		const { id, agent, published } = await publishedDocument();
		const rename = (from: AdminDocument, slug: string) =>
			run('documents.update', agent, {
				id: published.id,
				expectedUpdatedAt: from.updatedAt,
				slug,
				categoryId: published.categoryId,
				tier: 'request',
				position: 0,
				groupIds: []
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
		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request.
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
			description: `Upload a.pdf as the new en file of the published document ${junk}`,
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

	it('delete_file removes the row and the object; a file of another document is not_found', async () => {
		const id = await person();
		const agent = await agentOf(id);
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

		// A draft document's file is deleted without anybody's confirmation.
		expect(
			await run('documents.delete_file', agent, { documentId: created.id, fileId: uploaded.fileId })
		).toEqual({ deleted: true });
		expect(await storedObjects()).toBe(before - 1);
		const [event] = await events('document_file.deleted', uploaded.fileId);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { documentId: created.id }
		});
	});

	it('delete_file on a published document through an agent needs confirmation', async () => {
		const { confirmPendingAction, db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', agent, {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };
		// The upload moved the document's version.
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
		expect(await storedObjects()).toBe(before - 1);
		const [event] = await events('document_file.deleted', uploaded.fileId);
		expect(event!.meta).toMatchObject({ documentId: created.id, confirmedVia: 'console' });
	});

	// The description names the document by the slug read when the agent asked,
	// so the document's version is pinned with it (see controls.delete).
	it('a pending delete_file fails as stale once the document changed, and deletes nothing', async () => {
		const { confirmPendingAction, db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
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
				position: 0,
				groupIds: []
			}) as Promise<AdminDocument>;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = await rename(published, junk);

		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request. Sent none, the server's own read is pinned.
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

	// A person confirming a publish has read the draft's files. The version the
	// pending publish carries is the document's, so a file added or removed
	// after the asking has to move it, or what goes live is not what was read.
	it('a pending publish fails as stale once a file was uploaded, and the document stays a draft', async () => {
		const { confirmPendingAction, db } = await modules();
		const id = await person();
		const agent = await agentOf(id);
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

		// A draft's file needs nobody, which is what the swap relies on.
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
		const { confirmPendingAction, db } = await modules();
		const id = await person();
		const agent = await agentOf(id);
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
		const id = await person();
		const created = await newDocument(inConsole(id));
		const uploaded = (await run('documents.upload_file', inConsole(id), {
			documentId: created.id,
			locale: 'de',
			filename: 'a.pdf',
			contentBase64: base64(await pdf()),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		// A double click or a second tab submits the same form twice; the row
		// being gone is what the person asked for, not a 404 page.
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
		const id = await person();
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

		// The retry finds both, and this time the object goes with the row.
		expect(
			await run('documents.delete_file', inConsole(id), {
				documentId: created.id,
				fileId: uploaded.fileId
			})
		).toEqual({ deleted: true });
		expect(await stored(key)).toBe(false);
	});

	it('a document delete whose transaction fails at commit keeps the document and its objects', async () => {
		const id = await person();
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
		const { confirmPendingAction, db } = await modules();
		const id = await person();
		const agent = await agentOf(id);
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

		// The operation's savepoint is released; the confirmation around it is
		// what fails.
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
