import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	addDocumentFile,
	createCategory,
	createDocument
} from '../../src/lib/server/content/documents';
import {
	auditEvent,
	documentCategory,
	outboundEmail,
	setting
} from '../../src/lib/server/db/schema';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { sweepStorage } from '../../src/lib/server/storage/sweep';

/**
 * The storage sweep (`storage:sweep`): what it deletes is unrecoverable, so
 * every case here is about what it must keep.
 */
let db: Db;
let close: () => Promise<void>;
let root: string;
let storage: StorageAdapter;
const categories: string[] = [];
const settings: string[] = [];
const mails: string[] = [];
const DAY = 24 * 60 * 60 * 1000;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'storage-sweep-'));
	storage = createLocalStorage(root);
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
	// Categories cascade to their documents and those to their files.
	if (categories.length > 0) {
		await db.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}
	if (settings.length > 0) await db.delete(setting).where(inArray(setting.key, settings));
	if (mails.length > 0) await db.delete(outboundEmail).where(inArray(outboundEmail.id, mails));
	await close();
});

/** Stores an object written `ageMs` ago. */
async function object(ageMs: number): Promise<string> {
	const key = newStorageKey();
	await storage.put(key, new Uint8Array([1]));
	const when = new Date(Date.now() - ageMs);
	await utimes(join(root, key), when, when);
	return key;
}

async function namedByFile(key: string): Promise<void> {
	const categoryId = await createCategory(db, {
		slug: `sweep-${randomUUID().slice(0, 8)}`,
		position: 0
	});
	categories.push(categoryId);
	const documentId = await createDocument(db, {
		slug: `sweep-${randomUUID().slice(0, 8)}`,
		categoryId,
		position: 0
	});
	await addDocumentFile(db, {
		documentId,
		locale: 'de',
		storageKey: key,
		sha256: '0'.repeat(64),
		sizeBytes: 1,
		filename: 'a.pdf',
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});
}

async function sweepEvents(): Promise<number> {
	const rows = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'stored_object.deleted'), isNull(auditEvent.subjectId)));
	return rows.length;
}

describe('sweepStorage', () => {
	it('deletes an old object nothing names, and keeps every named and every new one', async () => {
		const orphan = await object(2 * DAY);
		const fresh = await object(60 * 60 * 1000);
		const byFile = await object(2 * DAY);
		const byBranding = await object(2 * DAY);
		const byFont = await object(2 * DAY);
		const byMail = await object(2 * DAY);

		await namedByFile(byFile);
		// The branding setting's shape, under a key of this file's own: the
		// sweep reads every setting, whatever it is called.
		const settingKey = `sweep-test-${randomUUID()}`;
		settings.push(settingKey);
		await db.insert(setting).values({
			key: settingKey,
			value: {
				logoStorageKey: byBranding,
				fonts: { '400': { storageKey: byFont, contentType: 'font/woff2', sha256: 'x' } }
			}
		});
		// Sent, so no other file's drain claims it.
		const [mail] = await db
			.insert(outboundEmail)
			.values({
				to: `sweep-${randomUUID()}@example.test`,
				template: 'nda_record',
				locale: 'de',
				status: 'sent',
				payload: {
					attachments: [
						{ filename: 'acceptance.pdf', contentType: 'application/pdf', storageKey: byMail }
					]
				}
			})
			.returning({ id: outboundEmail.id });
		mails.push(mail!.id);

		const before = await sweepEvents();
		expect(await sweepStorage(db, storage)).toBe(1);

		expect(await storage.stat(orphan)).toBeNull();
		for (const kept of [fresh, byFile, byBranding, byFont, byMail]) {
			expect(await storage.stat(kept)).not.toBeNull();
		}
		const events = await db
			.select()
			.from(auditEvent)
			.where(eq(auditEvent.action, 'stored_object.deleted'));
		expect(events).toHaveLength(before + 1);
		expect(events.at(-1)).toMatchObject({
			actorType: 'system',
			subjectType: 'stored_object',
			meta: { objectCount: 1 }
		});
	});

	it('records nothing when it deletes nothing', async () => {
		await object(60 * 60 * 1000);
		const before = await sweepEvents();

		expect(await sweepStorage(db, storage)).toBe(0);
		expect(await sweepEvents()).toBe(before);
	});

	it('deletes nothing when the database names none of the old objects', async () => {
		// A deployment started against an empty or another database: to it,
		// every file is one no row names.
		const kept = [await object(2 * DAY), await object(2 * DAY)];

		expect(await sweepStorage(db, storage)).toBe(0);
		for (const key of kept) expect(await storage.stat(key)).not.toBeNull();
	});

	it('deletes nothing when more objects are unnamed than leftovers explain', async () => {
		const byFile = await object(2 * DAY);
		await namedByFile(byFile);
		const kept = [await object(2 * DAY), await object(2 * DAY), await object(2 * DAY)];
		const before = await sweepEvents();

		// A database restored without its files names fewer than the store holds.
		expect(await sweepStorage(db, storage, { maxUnnamed: 2 })).toBe(0);
		for (const key of kept) expect(await storage.stat(key)).not.toBeNull();
		expect(await sweepEvents()).toBe(before);

		// The same store, within the bound, is swept.
		expect(await sweepStorage(db, storage, { maxUnnamed: 3 })).toBe(3);
		expect(await storage.stat(byFile)).not.toBeNull();
	});
});
