import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blankPdf, drawnText } from '../helpers/pdf';
import { trailerId } from '../helpers/pdf-runs';
import { fakeRequestEvent } from '../helpers/request-event';
import { inDays, SeededRows, seedAgreement, seedInertGrant } from '../setup/fixtures';
import type { Db } from '../../src/lib/server/db';
import type { recordDownload as RecordDownload } from '../../src/lib/server/delivery/serve';

/**
 * A way to make one event write fail without a hook in the production
 * signature: the bundle's `recordDownload` passes through unless a case sets
 * `recordFault.current`, and that case puts it back.
 */
const recordFault = vi.hoisted(() => ({ current: null as typeof RecordDownload | null }));

/**
 * The public pack's route packs every listed document in the database, and one
 * whose stored object is missing refuses the whole pack. Other files leave such
 * rows in the shared database, so while a case sets `packListing.categories`
 * the list is the real one cut down to those categories: every predicate still
 * runs, and nothing this file did not seed can decide the outcome.
 */
const packListing = vi.hoisted(() => ({ categories: null as readonly string[] | null }));

vi.mock('../../src/lib/server/content/documents', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/lib/server/content/documents')>();
	return {
		...actual,
		listPortalDocuments: async (...args: Parameters<typeof actual.listPortalDocuments>) => {
			const listed = await actual.listPortalDocuments(...args);
			const own = packListing.categories;
			return own ? listed.filter((category) => own.includes(category.id)) : listed;
		}
	};
});

vi.mock('../../src/lib/server/delivery/serve', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/lib/server/delivery/serve')>();
	return {
		...actual,
		recordDownload: (...args: Parameters<typeof actual.recordDownload>) =>
			(recordFault.current ?? actual.recordDownload)(...args)
	};
});

/**
 * "Download all" (spec §6.9). The bundle is the one new path out of storage,
 * so what is pinned here is that it is no wider than the single download: the
 * same per-file checks, the same watermark, the same event per file — and all
 * or nothing, so neither the log nor the visitor ever holds half a bundle.
 *
 * The environment is owned here for the same reason as delivery-serve.test.ts:
 * `deliverGatedFile` reaches for the lazy config and storage singletons.
 */
let storageDir: string;

beforeAll(async () => {
	storageDir = await mkdtemp(join(tmpdir(), 'delivery-bundle-'));
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: storageDir
	});
});

const seeded = new SeededRows();
const staff: string[] = [];
const rateLimitKeys: string[] = [];
const TIERS = ['request', 'nda'] as const;

/** A client address of this file's own, and the limiter row it will create, for cleanup. */
async function address(scope: string): Promise<string> {
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const ip = `198.51.100.${rateLimitKeys.length + 1}`;
	rateLimitKeys.push(rateLimitKey(scope, ip));
	return ip;
}

async function revoke(grantId: string): Promise<void> {
	const { revokeGrant } = await import('../../src/lib/server/access/grants');
	const { seedStaff } = await import('../setup/fixtures');
	const handle = await db();
	const staffId = await seedStaff(handle);
	staff.push(staffId);
	await revokeGrant(handle, grantId, staffId);
}

async function db(): Promise<Db> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	return getDb();
}

afterAll(async () => {
	const { rateLimit, staffUser } = await import('../../src/lib/server/db/schema');
	const handle = await db();
	// The grants first, inside `cleanUp`: a revoked one names its staff member.
	await seeded.cleanUp(handle);
	if (staff.length > 0) await handle.delete(staffUser).where(inArray(staffUser.id, staff));
	if (rateLimitKeys.length > 0) {
		await handle.delete(rateLimit).where(inArray(rateLimit.key, rateLimitKeys));
	}
	// Every object this file stored lives in its own directory.
	await rm(storageDir, { recursive: true, force: true });
});

interface Holder {
	id: string;
	email: string;
	name: string;
	company: string;
}

async function seedHolder(): Promise<Holder> {
	const { requester } = await import('../../src/lib/server/db/schema');
	const email = `bundle-${randomUUID()}@acme.example`;
	const [row] = await (
		await db()
	)
		.insert(requester)
		.values({
			email,
			name: 'Bundle Holder',
			company: 'Acme Bundles',
			companyDomain: 'acme.example',
			locale: 'de'
		})
		.returning({ id: requester.id });
	seeded.requesters.push(row!.id);
	return { id: row!.id, email, name: 'Bundle Holder', company: 'Acme Bundles' };
}

/** A published document with one current German file, stored for real. */
async function seedFile(
	input: {
		filename?: string;
		position?: number;
		tier?: 'public' | 'request' | 'nda';
		status?: 'draft' | 'published';
	} = {}
): Promise<{ documentId: string; fileId: string; storageKey: string }> {
	const { getStorage, newStorageKey } = await import('../../src/lib/server/storage');
	const { document, documentCategory, documentFile } =
		await import('../../src/lib/server/db/schema');
	const handle = await db();

	const [category] = await handle
		.insert(documentCategory)
		.values({ slug: `bundle-${randomUUID()}`, position: 0 })
		.returning({ id: documentCategory.id });
	seeded.categories.push(category!.id);

	const [doc] = await handle
		.insert(document)
		.values({
			slug: `bundle-${randomUUID()}`,
			categoryId: category!.id,
			tier: input.tier ?? 'request',
			status: input.status ?? 'published',
			position: input.position ?? 0
		})
		.returning({ id: document.id });
	seeded.documents.push(doc!.id);

	const storageKey = newStorageKey();
	const stored = await getStorage().put(storageKey, await blankPdf(1));

	const [file] = await handle
		.insert(documentFile)
		.values({
			documentId: doc!.id,
			locale: 'de',
			version: 1,
			storageKey,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			filename: input.filename ?? 'policy.pdf',
			contentType: 'application/pdf',
			isCurrent: true
		})
		.returning({ id: documentFile.id });

	return { documentId: doc!.id, fileId: file!.id, storageKey };
}

async function grant(
	holder: Holder,
	documentIds: string[],
	expiresAt: Date = inDays(30)
): Promise<string> {
	const { createGrant } = await import('../../src/lib/server/access/grants');
	const { grantId } = await createGrant(await db(), {
		requesterId: holder.id,
		requestId: null,
		documentIds,
		tiers: [],
		groupIds: [],
		termDays: 30,
		expiresAt,
		acceptanceDueAt: null
	});
	seeded.grants.push(grantId);
	return grantId;
}

async function downloadEvents(fileIds: string[]) {
	const { auditEvent } = await import('../../src/lib/server/db/schema');
	return (await db())
		.select()
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'document.downloaded'), inArray(auditEvent.subjectId, fileIds))
		);
}

async function bundle(holder: Holder, fileIds: string[], at?: Date) {
	const { bundleReadyDocuments } = await import('../../src/lib/server/delivery/bundle');
	return bundleReadyDocuments(await db(), {
		requester: holder,
		locale: 'de',
		fileIds,
		tiers: TIERS,
		ip: '203.0.113.9',
		ua: 'bundle-test',
		at
	});
}

describe('bundleReadyDocuments', () => {
	it('zips every granted file, watermarked, with one download event each', async () => {
		const holder = await seedHolder();
		const first = await seedFile({ filename: 'first.pdf' });
		const second = await seedFile({ filename: 'second.pdf' });
		await grant(holder, [first.documentId, second.documentId]);

		const result = await bundle(holder, [first.fileId, second.fileId]);
		expect(result).not.toBeNull();

		const entries = unzipSync(result!.bytes);
		expect(Object.keys(entries).sort()).toEqual(['first.pdf', 'second.pdf']);
		for (const bytes of Object.values(entries)) {
			expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
			const drawn = await drawnText(bytes);
			expect(drawn).toContain(holder.email);
			expect(drawn).toContain(holder.name);
			expect(drawn).toContain(holder.company);
		}

		const events = await downloadEvents([first.fileId, second.fileId]);
		expect(events).toHaveLength(2);
		expect(events.map((event) => event.subjectId).sort()).toEqual(
			[first.fileId, second.fileId].sort()
		);
		for (const event of events) {
			expect(event.actorType).toBe('requester');
			expect(event.actorId).toBe(holder.id);
			expect(event.subjectType).toBe('document_file');
			expect((event.meta as { watermarked: boolean }).watermarked).toBe(true);
		}
	});

	it('records each file exactly as a single download records it', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const holder = await seedHolder();
		const single = await seedFile();
		const bundled = await seedFile();
		const another = await seedFile();
		await grant(holder, [single.documentId, bundled.documentId, another.documentId]);

		const response = await serveDocumentFile(
			fakeRequestEvent({
				params: { fileId: single.fileId },
				locals: { locale: 'de', requester: holder },
				clientAddress: await address('download:ip')
			}),
			{ tiers: TIERS, gated: true }
		);
		expect(response.status).toBe(200);
		const served = await PDFDocument.load(new Uint8Array(await response.arrayBuffer()));
		expect(await bundle(holder, [bundled.fileId, another.fileId])).not.toBeNull();

		const [one] = await downloadEvents([single.fileId]);
		const [two] = await downloadEvents([bundled.fileId]);
		const shape = (event: typeof one) => ({
			actorType: event!.actorType,
			action: event!.action,
			subjectType: event!.subjectType,
			metaKeys: Object.keys(event!.meta as object).sort(),
			watermarked: (event!.meta as { watermarked: boolean }).watermarked
		});
		expect(shape(two)).toEqual(shape(one));
		expect(two!.meta).toMatchObject({ documentId: bundled.documentId, locale: 'de', version: 1 });
		expect((one!.meta as { deliveryId: string }).deliveryId).toBe(trailerId(served));
	});

	it('returns null and records nothing when one stored object is gone', async () => {
		const { getStorage } = await import('../../src/lib/server/storage');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);
		await getStorage().delete(second.storageKey);

		expect(await bundle(holder, [first.fileId, second.fileId])).toBeNull();
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});

	it('returns null and records nothing when one file is outside the grant', async () => {
		const holder = await seedHolder();
		const first = await seedFile();
		const outside = await seedFile();
		await grant(holder, [first.documentId]);

		expect(await bundle(holder, [first.fileId, outside.fileId])).toBeNull();
		expect(await downloadEvents([first.fileId, outside.fileId])).toHaveLength(0);
	});

	// The review's question: access that lapses between the page computing what
	// is ready and the bundle delivering it. Every file is re-checked at
	// delivery, so the second file's revoked grant refuses the whole bundle —
	// after the first file was already delivered, which is what makes this the
	// all-or-nothing case rather than an early exit.
	it('refuses the whole bundle when access to a later file lapses before delivery', async () => {
		const { grantedDocumentList, readyFileIds } =
			await import('../../src/lib/server/access/your-documents');
		const handle = await db();
		const holder = await seedHolder();
		const first = await seedFile({ position: 0 });
		const second = await seedFile({ position: 1 });
		await grant(holder, [first.documentId]);
		const lapsing = await grant(holder, [second.documentId]);

		const { documents } = await grantedDocumentList(handle, holder.id, {
			locale: 'de',
			locales: ['de', 'en']
		});
		const ready = readyFileIds(documents);
		expect(ready).toEqual([first.fileId, second.fileId]);

		await revoke(lapsing);

		expect(await bundle(holder, ready)).toBeNull();
		expect(await downloadEvents(ready)).toHaveLength(0);
	});

	// Each refusal reached directly, with a granted file beside it, rather than
	// through a page that would never list it: the bundle's own checks are what
	// a hand-built list of ids meets.
	it.each([
		['a public-tier file', { tier: 'public' }],
		['a draft document', { status: 'draft' }]
	] as const)('refuses the whole bundle for %s, recording nothing', async (_, shape) => {
		const holder = await seedHolder();
		const ready = await seedFile({ position: 0 });
		const refused = await seedFile({ position: 1, ...shape });
		await grant(holder, [ready.documentId, refused.documentId]);

		expect(await bundle(holder, [ready.fileId, refused.fileId])).toBeNull();
		expect(await downloadEvents([ready.fileId, refused.fileId])).toHaveLength(0);
	});

	it('refuses the whole bundle for a document whose grant waits on an agreement', async () => {
		const { accessGrantDocument } = await import('../../src/lib/server/db/schema');
		const handle = await db();
		const holder = await seedHolder();
		const ready = await seedFile({ position: 0 });
		const waiting = await seedFile({ position: 1, tier: 'nda' });
		await grant(holder, [ready.documentId]);

		const { templateId } = await seedAgreement(handle, {
			slug: `bundle-${randomUUID().slice(0, 8)}`,
			locales: ['de', 'en']
		});
		seeded.templates.push(templateId);
		const inert = await seedInertGrant(handle, { requesterId: holder.id, requires: [templateId] });
		seeded.grants.push(inert);
		await handle
			.insert(accessGrantDocument)
			.values({ grantId: inert, documentId: waiting.documentId });

		expect(await bundle(holder, [ready.fileId, waiting.fileId])).toBeNull();
		expect(await downloadEvents([ready.fileId, waiting.fileId])).toHaveLength(0);
	});

	it('gives two files with the same name two distinct entries', async () => {
		const holder = await seedHolder();
		const first = await seedFile({ filename: 'policy.pdf' });
		const second = await seedFile({ filename: 'Policy.pdf' });
		await grant(holder, [first.documentId, second.documentId]);

		const result = await bundle(holder, [first.fileId, second.fileId]);
		expect(Object.keys(unzipSync(result!.bytes))).toEqual(['policy.pdf', 'Policy (2).pdf']);
	});

	it('writes a hostile filename as a safe entry name', async () => {
		const holder = await seedHolder();
		const names = [
			'../../etc/passwd',
			'report\nfinal.pdf',
			// A right-to-left override makes `invoice\u202Efdp.exe` display as
			// "invoiceexe.pdf"; a C1 control rides along.
			'invoice\u202Efdp\u0085.exe',
			`${'a'.repeat(396)}.pdf`,
			'notes.pdf. . .',
			// The same visible name, composed and decomposed: one name once
			// normalised, so two entries.
			'Pr\u00fcfbericht.pdf',
			'Pru\u0308fbericht.pdf'
		];
		const files = [];
		for (const filename of names) files.push(await seedFile({ filename }));
		await grant(
			holder,
			files.map((file) => file.documentId)
		);

		const result = await bundle(
			holder,
			files.map((file) => file.fileId)
		);
		expect(Object.keys(unzipSync(result!.bytes))).toEqual([
			'passwd',
			'reportfinal.pdf',
			'invoicefdp.exe',
			`${'a'.repeat(176)}.pdf`,
			'notes.pdf',
			'Pr\u00fcfbericht.pdf',
			'Pr\u00fcfbericht (2).pdf'
		]);
	});

	// The ceiling is all or nothing like every other refusal: a bundle that
	// passes it is refused whole, not cut short to what fitted.
	it('returns null and records nothing when the files pass the size ceiling', async () => {
		const { deliverGatedFile } = await import('../../src/lib/server/delivery/serve');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		// One stamped file's size, delivered without recording: the ceiling
		// admits one file and not two.
		const one = await deliverGatedFile(await db(), {
			fileId: first.fileId,
			requester: holder,
			locale: 'de',
			tiers: TIERS
		});
		const maxBytes = Math.floor(one!.bytes.byteLength * 1.5);

		const { bundleReadyDocuments } = await import('../../src/lib/server/delivery/bundle');
		const result = await bundleReadyDocuments(await db(), {
			requester: holder,
			locale: 'de',
			fileIds: [first.fileId, second.fileId],
			tiers: TIERS,
			ip: null,
			ua: null,
			maxBytes
		});
		expect(result).toBeNull();
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});

	it('keeps no event when recording one of them fails', async () => {
		const { recordDownload } = await vi.importActual<
			typeof import('../../src/lib/server/delivery/serve')
		>('../../src/lib/server/delivery/serve');
		const { bundleReadyDocuments } = await import('../../src/lib/server/delivery/bundle');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		// The first event is written for real; the second write fails.
		let calls = 0;
		recordFault.current = async (handle, file, ctx) => {
			if (++calls === 2) throw new Error('audit write failed');
			await recordDownload(handle, file, ctx);
		};

		try {
			await expect(
				bundleReadyDocuments(await db(), {
					requester: holder,
					locale: 'de',
					fileIds: [first.fileId, second.fileId],
					tiers: TIERS,
					ip: null,
					ua: null
				})
			).rejects.toThrow('audit write failed');
		} finally {
			recordFault.current = null;
		}
		expect(calls).toBe(2);
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});

	it('gives each copy its own delivery id, the one its event records', async () => {
		// F-14: the id survives removal of the visible stamp and leads a leaked copy to its event.
		const holder = await seedHolder();
		const first = await seedFile({ filename: 'first.pdf' });
		const second = await seedFile({ filename: 'second.pdf' });
		await grant(holder, [first.documentId, second.documentId]);
		const at = new Date('2026-11-02T10:00:00.000Z');

		const one = unzipSync((await bundle(holder, [first.fileId, second.fileId], at))!.bytes);
		const events = await downloadEvents([first.fileId, second.fileId]);
		const recorded = (fileId: string) =>
			(events.find((event) => event.subjectId === fileId)!.meta as { deliveryId: string })
				.deliveryId;

		const firstId = trailerId(await PDFDocument.load(one['first.pdf']!));
		expect(firstId).toMatch(/^[0-9a-f]{32}$/);
		expect(firstId).toBe(recorded(first.fileId));
		expect(trailerId(await PDFDocument.load(one['second.pdf']!))).toBe(recorded(second.fileId));
		expect(firstId).not.toBe(recorded(second.fileId));

		const two = unzipSync((await bundle(holder, [first.fileId], at))!.bytes);
		expect(trailerId(await PDFDocument.load(two['first.pdf']!))).not.toBe(firstId);
	});

	it('names the archive after the organisation and the day', async () => {
		const { archiveName } = await import('../../src/lib/server/delivery/bundle');
		const at = new Date('2026-12-03T23:30:00.000Z');
		expect(archiveName('Société Générale & Co.', at)).toBe(
			'societe-generale-co-documents-2026-12-03.zip'
		);
		expect(archiveName('信頼センター', at)).toBe('documents-documents-2026-12-03.zip');
	});
});

/**
 * The body both archive routes answer with. The slot it is given is what
 * bounds how many archives a process holds, so what is pinned is when the slot
 * goes back: once, when the last byte has been handed over, when the reader
 * gives up, or when the deadline passes with the archive still unread.
 */
describe('archiveBody', () => {
	const bytes = Uint8Array.from({ length: 200 * 1024 }, (_, index) => index % 251);

	it('hands the archive out a piece at a time and frees the slot with the last', async () => {
		const { archiveBody } = await import('../../src/lib/server/delivery/bundle');
		const release = vi.fn();
		const reader = archiveBody(bytes, release).getReader();

		const first = await reader.read();
		expect(first.value!.byteLength).toBe(64 * 1024);
		// Nothing is produced ahead of the reader, and the slot is still held.
		expect(release).not.toHaveBeenCalled();

		const pieces = [first.value!];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			pieces.push(value);
		}
		expect(Buffer.concat(pieces).equals(Buffer.from(bytes))).toBe(true);
		expect(release).toHaveBeenCalledTimes(1);
	});

	it('frees the slot when the reader gives up', async () => {
		const { archiveBody } = await import('../../src/lib/server/delivery/bundle');
		const release = vi.fn();
		const reader = archiveBody(bytes, release).getReader();
		await reader.read();
		expect(release).not.toHaveBeenCalled();

		await reader.cancel();
		expect(release).toHaveBeenCalledTimes(1);
	});

	it('fails the download and frees the slot when the deadline passes unread', async () => {
		const { archiveBody } = await import('../../src/lib/server/delivery/bundle');
		const release = vi.fn();
		const reader = archiveBody(bytes, release, 20).getReader();
		await reader.read();
		expect(release).not.toHaveBeenCalled();

		await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
		await expect(reader.read()).rejects.toThrow('not read in time');
		await reader.cancel().catch(() => {});
		expect(release).toHaveBeenCalledTimes(1);
	});

	it('allows a slow line the time the ceiling needs, and a small archive far less', async () => {
		const { BUNDLE_MAX_BYTES, sendDeadlineMs } =
			await import('../../src/lib/server/delivery/bundle');
		// 1 Mbit/s plus half a minute: about 28 minutes at the ceiling.
		expect(sendDeadlineMs(BUNDLE_MAX_BYTES)).toBe(30_000 + (BUNDLE_MAX_BYTES / 125_000) * 1000);
		expect(sendDeadlineMs(5 * 1024 * 1024)).toBeLessThan(75_000);
	});
});

describe('entryNames', () => {
	it('keeps the last segment, drops control characters and leading dots, never empty', async () => {
		const { entryNames } = await import('../../src/lib/server/delivery/bundle');
		expect(
			entryNames(['..\\..\\boot.ini', '.hidden.pdf', '..', 'a\u0000b\u007f.pdf', '   ', 'x/'])
		).toEqual([
			'boot.ini',
			'hidden.pdf',
			'document.pdf',
			'ab.pdf',
			'document (2).pdf',
			'document (3).pdf'
		]);
	});

	it('caps a name in UTF-8 bytes, cut between characters, keeping the extension', async () => {
		const { entryNames } = await import('../../src/lib/server/delivery/bundle');
		const bytes = (name: string) => new TextEncoder().encode(name).byteLength;
		// Three bytes each in UTF-8, one UTF-16 unit; four bytes and two units.
		const [cjk, emoji, suffixed] = entryNames([
			`${'信'.repeat(100)}.pdf`,
			`${'😀'.repeat(60)}.pdf`,
			`${'信'.repeat(100)}.pdf`
		]);

		expect(cjk).toBe(`${'信'.repeat(58)}.pdf`);
		expect(bytes(cjk!)).toBeLessThanOrEqual(180);
		expect(emoji).toBe(`${'😀'.repeat(44)}.pdf`);
		// With the u flag a pair is one code point, so this matches only half of one.
		expect(emoji).not.toMatch(/[\uD800-\uDFFF]/u);
		expect(suffixed).toBe(`${'信'.repeat(57)} (2).pdf`);
		expect(bytes(suffixed!)).toBeLessThanOrEqual(180);
	});

	it('suffixes past a name that is already taken', async () => {
		const { entryNames } = await import('../../src/lib/server/delivery/bundle');
		expect(entryNames(['a.pdf', 'a (2).pdf', 'a.pdf'])).toEqual([
			'a.pdf',
			'a (2).pdf',
			'a (3).pdf'
		]);
	});
});

describe('the ready set', () => {
	it('leaves out a document waiting on an unaccepted agreement', async () => {
		const { grantedDocumentList, readyFileIds, heldBackDocumentList } =
			await import('../../src/lib/server/access/your-documents');
		const { accessGrantDocument } = await import('../../src/lib/server/db/schema');
		const handle = await db();
		const holder = await seedHolder();
		const ready = await seedFile({ position: 0 });
		const waiting = await seedFile({ position: 1, tier: 'request' });
		await grant(holder, [ready.documentId]);

		const { templateId } = await seedAgreement(handle, {
			slug: `bundle-${randomUUID().slice(0, 8)}`,
			locales: ['de', 'en']
		});
		seeded.templates.push(templateId);
		const inert = await seedInertGrant(handle, { requesterId: holder.id, requires: [templateId] });
		seeded.grants.push(inert);
		await handle
			.insert(accessGrantDocument)
			.values({ grantId: inert, documentId: waiting.documentId });
		// What makes it wait: its group asks for the agreement now.
		const { accessGroup, documentGroup } = await import('../../src/lib/server/db/schema');
		const [group] = await handle
			.insert(accessGroup)
			.values({ slug: `bundle-gate-${randomUUID().slice(0, 8)}`, ndaTemplateId: templateId })
			.returning({ id: accessGroup.id });
		seeded.groups.push(group!.id);
		await handle
			.insert(documentGroup)
			.values({ documentId: waiting.documentId, groupId: group!.id });

		const granted = await grantedDocumentList(handle, holder.id, {
			locale: 'de',
			locales: ['de', 'en']
		});
		expect(readyFileIds(granted.documents)).toEqual([ready.fileId]);
		expect(
			(
				await heldBackDocumentList(handle, holder.id, {
					locale: 'de',
					locales: ['de', 'en'],
					granted: granted.documents
				})
			).waiting.map((row) => row.documentId)
		).toEqual([waiting.documentId]);
	});
});

describe('the end date the page states', () => {
	it('ends together only when every document ends on the same day', async () => {
		const { grantedDocumentList } = await import('../../src/lib/server/access/your-documents');
		const handle = await db();
		const options = { locale: 'de', locales: ['de', 'en'] };

		// Minutes apart, one day: "your access ends on".
		const together = await seedHolder();
		const a = await seedFile();
		const b = await seedFile();
		const noon = new Date(Date.UTC(2031, 0, 15, 12, 0));
		await grant(together, [a.documentId], noon);
		await grant(together, [b.documentId], new Date(noon.getTime() + 5 * 60_000));
		expect(await grantedDocumentList(handle, together.id, options)).toMatchObject({
			expiresAt: noon,
			endsTogether: true
		});

		// Different days: only "some of these documents" end on the soonest.
		const apart = await seedHolder();
		const c = await seedFile();
		const d = await seedFile();
		await grant(apart, [c.documentId], noon);
		await grant(apart, [d.documentId], new Date(noon.getTime() + 2 * 86_400_000));
		expect(await grantedDocumentList(handle, apart.id, options)).toMatchObject({
			expiresAt: noon,
			endsTogether: false
		});
	});
});

describe('GET /access/documents/all', () => {
	async function get(
		holder: Holder | null,
		setHeaders?: (headers: Record<string, string>) => void
	) {
		const { GET } = await import('../../src/routes/(portal)/access/documents/all/+server');
		return GET(
			fakeRequestEvent({
				params: {},
				locals: { locale: 'de', requester: holder },
				setHeaders,
				// Its own address per call, so this file never exhausts its own bucket.
				clientAddress: await address('download-all:ip')
			}) as Parameters<typeof GET>[0]
		);
	}

	it('serves the archive with the download headers', async () => {
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		const response = await get(holder);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/zip');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(response.headers.get('content-disposition')).toMatch(
			/^attachment; filename\*=UTF-8''.+-documents-\d{4}-\d{2}-\d{2}\.zip$/
		);
		const body = new Uint8Array(await response.arrayBuffer());
		expect(Number(response.headers.get('content-length'))).toBe(body.byteLength);
		expect(Object.keys(unzipSync(body))).toHaveLength(2);
	});

	it('answers 404 without a session', async () => {
		await expect(get(null)).rejects.toMatchObject({ status: 404 });
	});

	it('answers 404 for a single ready file, which is the single download', async () => {
		const holder = await seedHolder();
		const only = await seedFile();
		await grant(holder, [only.documentId]);

		await expect(get(holder)).rejects.toMatchObject({ status: 404 });
		expect(await downloadEvents([only.fileId])).toHaveLength(0);
	});

	it('answers 404 and records nothing once the grant has expired or been revoked', async () => {
		const { accessGrant } = await import('../../src/lib/server/db/schema');
		const handle = await db();

		const expired = await seedHolder();
		const a = await seedFile();
		const b = await seedFile();
		const expiredGrant = await grant(expired, [a.documentId, b.documentId]);
		await handle
			.update(accessGrant)
			.set({ expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(accessGrant.id, expiredGrant));

		const revoked = await seedHolder();
		const c = await seedFile();
		const d = await seedFile();
		const revokedGrant = await grant(revoked, [c.documentId, d.documentId]);
		await revoke(revokedGrant);

		await expect(get(expired)).rejects.toMatchObject({ status: 404 });
		await expect(get(revoked)).rejects.toMatchObject({ status: 404 });
		expect(await downloadEvents([a.fileId, b.fileId, c.fileId, d.fileId])).toHaveLength(0);
	});

	// Per person, not only per address: ten an hour, and the eleventh refused
	// even from a fresh address. The limit is spent before the ready set is
	// read, so a requester with nothing to bundle exercises it cheaply.
	it('refuses the eleventh bundle in an hour for one requester', async () => {
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const holder = await seedHolder();
		rateLimitKeys.push(rateLimitKey('download-all:requester', holder.id));

		for (let attempt = 0; attempt < 10; attempt++) {
			await expect(get(holder)).rejects.toMatchObject({ status: 404 });
		}
		const headers: Record<string, string> = {};
		await expect(get(holder, (set) => Object.assign(headers, set))).rejects.toMatchObject({
			status: 429
		});
		const wait = Number(headers['retry-after']);
		expect(wait).toBeGreaterThan(0);
		expect(wait).toBeLessThanOrEqual(3600);
	});

	// BUNDLE_CONCURRENCY per process: past it, the person is sent back to the
	// page, which says why, and nothing is built or recorded.
	it('sends the person back to the page while two bundles are being built', async () => {
		const { BUNDLE_CONCURRENCY, claimBundleSlot } =
			await import('../../src/lib/server/delivery/bundle');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		const held = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
		try {
			expect(held.every(Boolean)).toBe(true);
			await expect(get(holder)).rejects.toMatchObject({
				status: 303,
				location: '/de/access?bundle=busy'
			});
			expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
		} finally {
			for (const release of held) release?.();
		}

		const response = await get(holder);
		expect(response.status).toBe(200);
		await response.body!.cancel();
	});

	// The archive stays in memory until the last byte has left, so the slot
	// that bounds memory is held for as long: a client that asks and never
	// reads keeps a slot, not an archive beside everyone else's.
	it('keeps its slot until the archive has been read', async () => {
		const { BUNDLE_CONCURRENCY, claimBundleSlot } =
			await import('../../src/lib/server/delivery/bundle');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		const unread = [];
		for (let slot = 0; slot < BUNDLE_CONCURRENCY; slot++) unread.push(await get(holder));
		expect(unread.map((response) => response.status)).toEqual(unread.map(() => 200));
		await expect(get(holder)).rejects.toMatchObject({
			status: 303,
			location: '/de/access?bundle=busy'
		});

		for (const response of unread) await response.arrayBuffer();
		const held = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
		try {
			expect(held.every(Boolean)).toBe(true);
		} finally {
			for (const release of held) release?.();
		}
	});

	it('frees its slot whether the bundle was served or refused', async () => {
		const { BUNDLE_CONCURRENCY, claimBundleSlot } =
			await import('../../src/lib/server/delivery/bundle');
		const { getStorage } = await import('../../src/lib/server/storage');
		const served = await seedHolder();
		const a = await seedFile();
		const b = await seedFile();
		await grant(served, [a.documentId, b.documentId]);
		const refused = await seedHolder();
		const c = await seedFile();
		const d = await seedFile();
		await grant(refused, [c.documentId, d.documentId]);
		await getStorage().delete(d.storageKey);

		const response = await get(served);
		expect(response.status).toBe(200);
		await response.arrayBuffer();
		await expect(get(refused)).rejects.toMatchObject({ status: 404 });

		// Every slot is free again: a leak in either path would leave one short.
		const held = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
		try {
			expect(held.every(Boolean)).toBe(true);
		} finally {
			for (const release of held) release?.();
		}
	});
});

/**
 * The public pack (PORTAL-PUBLIC-PACK): the public-tier sibling of "Download
 * all", with no session. The same all-or-nothing rule and ceiling, files
 * untouched, one event per file with no requester.
 */
describe('bundlePublicDocuments', () => {
	async function pack(fileIds: string[], maxBytes?: number) {
		const { bundlePublicDocuments } = await import('../../src/lib/server/delivery/bundle');
		return bundlePublicDocuments(await db(), {
			fileIds,
			ip: '203.0.113.9',
			ua: 'pack-test',
			maxBytes
		});
	}

	it('zips every public file untouched, with one unwatermarked event each', async () => {
		const { getStorage } = await import('../../src/lib/server/storage');
		const first = await seedFile({ tier: 'public', filename: 'first.pdf' });
		const second = await seedFile({ tier: 'public', filename: 'second.pdf' });

		const result = await pack([first.fileId, second.fileId]);
		expect(result).not.toBeNull();

		const entries = unzipSync(result!.bytes);
		expect(Object.keys(entries).sort()).toEqual(['first.pdf', 'second.pdf']);
		const stored = new Uint8Array(
			await new Response(await getStorage().stream(first.storageKey)).arrayBuffer()
		);
		expect(Buffer.from(entries['first.pdf']!).equals(Buffer.from(stored))).toBe(true);

		const events = await downloadEvents([first.fileId, second.fileId]);
		expect(events).toHaveLength(2);
		for (const event of events) {
			expect(event.actorType).toBe('requester');
			expect(event.actorId).toBeNull();
			expect(event.subjectType).toBe('document_file');
			expect(event.meta).toMatchObject({ tier: 'public', watermarked: false });
		}
	});

	it('records each file exactly as the single public download records it', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const single = await seedFile({ tier: 'public' });
		const packed = await seedFile({ tier: 'public' });

		const response = await serveDocumentFile(
			fakeRequestEvent({
				params: { fileId: single.fileId },
				locals: { locale: 'de', requester: null },
				clientAddress: await address('download:ip')
			}),
			{ tiers: ['public'], gated: false }
		);
		expect(response.status).toBe(200);
		await response.arrayBuffer();
		expect(await pack([packed.fileId])).not.toBeNull();

		const [one] = await downloadEvents([single.fileId]);
		const [two] = await downloadEvents([packed.fileId]);
		const shape = (event: typeof one) => ({
			actorType: event!.actorType,
			actorId: event!.actorId,
			action: event!.action,
			subjectType: event!.subjectType,
			metaKeys: Object.keys(event!.meta as object).sort(),
			watermarked: (event!.meta as { watermarked: boolean }).watermarked
		});
		expect(shape(two)).toEqual(shape(one));
	});

	// A hand-built list meets the bundle's own checks: a gated or draft file is
	// refused whole, never served without a session.
	it.each([
		['a request-tier file', { tier: 'request' }],
		['an nda-tier file', { tier: 'nda' }],
		['a draft public document', { tier: 'public', status: 'draft' }]
	] as const)('refuses the whole pack for %s, recording nothing', async (_, shape) => {
		const ready = await seedFile({ tier: 'public' });
		const refused = await seedFile(shape);

		expect(await pack([ready.fileId, refused.fileId])).toBeNull();
		expect(await downloadEvents([ready.fileId, refused.fileId])).toHaveLength(0);
	});

	it('returns null and records nothing when one stored object is gone', async () => {
		const { getStorage } = await import('../../src/lib/server/storage');
		const first = await seedFile({ tier: 'public' });
		const second = await seedFile({ tier: 'public' });
		await getStorage().delete(second.storageKey);

		expect(await pack([first.fileId, second.fileId])).toBeNull();
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});

	it('returns null and records nothing when the files pass the size ceiling', async () => {
		const { documentFile } = await import('../../src/lib/server/db/schema');
		const first = await seedFile({ tier: 'public' });
		const second = await seedFile({ tier: 'public' });
		const [row] = await (
			await db()
		)
			.select({ size: documentFile.sizeBytes })
			.from(documentFile)
			.where(eq(documentFile.id, first.fileId));

		// Both files are the same blank PDF: the ceiling admits one and not two.
		expect(await pack([first.fileId, second.fileId], Math.floor(row!.size * 1.5))).toBeNull();
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});

	it('keeps no event when recording one of them fails', async () => {
		const { recordDownload } = await vi.importActual<
			typeof import('../../src/lib/server/delivery/serve')
		>('../../src/lib/server/delivery/serve');
		const first = await seedFile({ tier: 'public' });
		const second = await seedFile({ tier: 'public' });

		let calls = 0;
		recordFault.current = async (handle, file, ctx) => {
			if (++calls === 2) throw new Error('audit write failed');
			await recordDownload(handle, file, ctx);
		};
		try {
			await expect(pack([first.fileId, second.fileId])).rejects.toThrow('audit write failed');
		} finally {
			recordFault.current = null;
		}
		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(0);
	});
});

describe('POST /documents/pack', () => {
	// `seeded.categories` itself, not a copy: it grows as the cases seed.
	beforeAll(() => {
		packListing.categories = seeded.categories;
	});
	afterAll(() => {
		packListing.categories = null;
	});

	/** A document the documents page lists: it needs a title and a category name. */
	async function listedFile(filename: string, tier: 'public' | 'request' = 'public') {
		const { document, documentCategoryTranslation, documentTranslation } =
			await import('../../src/lib/server/db/schema');
		const handle = await db();
		const file = await seedFile({ tier, filename });
		const [row] = await handle
			.select({ categoryId: document.categoryId })
			.from(document)
			.where(eq(document.id, file.documentId));
		await handle
			.insert(documentCategoryTranslation)
			.values({ categoryId: row!.categoryId, locale: 'de', name: 'Paket' });
		await handle
			.insert(documentTranslation)
			.values({ documentId: file.documentId, locale: 'de', title: filename });
		return file;
	}

	async function get(clientAddress?: string) {
		const { POST } = await import('../../src/routes/(portal)/documents/pack/+server');
		return POST(
			fakeRequestEvent({
				params: {},
				locals: { locale: 'de', pathLocale: 'de', requester: null },
				clientAddress: clientAddress ?? (await address('public-pack:ip'))
			}) as Parameters<typeof POST>[0]
		);
	}

	/** The outcome's status; a served archive is abandoned, which frees its slot. */
	async function statusOf(outcome: Response | Promise<Response>): Promise<number> {
		const settled = await Promise.resolve(outcome).catch((cause: { status: number }) => cause);
		if (settled instanceof Response) await settled.body?.cancel();
		return settled.status;
	}

	it('serves every listed public file, not cacheable, and leaves gated ones out', async () => {
		const first = await listedFile(`pack-${randomUUID()}.pdf`);
		const second = await listedFile(`pack-${randomUUID()}.pdf`);
		// Listed exactly as the public ones are, so the tier alone keeps it out.
		const gated = await listedFile(`gated-${randomUUID()}.pdf`, 'request');

		const response = await get();
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/zip');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('set-cookie')).toBeNull();
		expect(response.headers.get('content-disposition')).toMatch(
			/^attachment; filename\*=UTF-8''.+-documents-\d{4}-\d{2}-\d{2}\.zip$/
		);
		const body = new Uint8Array(await response.arrayBuffer());
		expect(Number(response.headers.get('content-length'))).toBe(body.byteLength);

		const names = Object.keys(unzipSync(body));
		const { documentFile } = await import('../../src/lib/server/db/schema');
		const files = await (
			await db()
		)
			.select({ id: documentFile.id, filename: documentFile.filename })
			.from(documentFile)
			.where(inArray(documentFile.id, [first.fileId, second.fileId, gated.fileId]));
		const nameOf = (id: string) => files.find((file) => file.id === id)!.filename;
		expect(names).toContain(nameOf(first.fileId));
		expect(names).toContain(nameOf(second.fileId));
		expect(names).not.toContain(nameOf(gated.fileId));

		expect(await downloadEvents([first.fileId, second.fileId])).toHaveLength(2);
		expect(await downloadEvents([gated.fileId])).toHaveLength(0);
	});

	// The list never loads a gated document's file, so through the route the
	// function's own tier clause is not what keeps one out. Handed a gated row
	// that does carry a file, as a list that changed would hand it, it still
	// leaves the file out.
	it('takes no file from a gated row, even one that carries a file', async () => {
		const { publicPackFiles } = await import('../../src/lib/server/delivery/bundle');
		type Categories = Parameters<typeof publicPackFiles>[0];
		const file = (id: string) => ({ id, filename: `${id}.pdf` });
		const categories = [
			{
				documents: [
					{ tier: 'public', file: file('open') },
					{ tier: 'request', file: file('on-request') },
					{ tier: 'nda', file: file('after-nda') },
					{ tier: 'public', file: null }
				]
			}
		] as unknown as Categories;

		expect(publicPackFiles(categories).map((entry) => entry.id)).toEqual(['open']);
	});

	// Ten an hour per address, and the eleventh refused before any work. The
	// first ten build the archive or answer 404, whatever else is published.
	it('refuses the eleventh pack in an hour from one address', async () => {
		const ip = await address('public-pack:ip');
		for (let attempt = 0; attempt < 10; attempt++) {
			expect(await statusOf(get(ip))).not.toBe(429);
		}
		await expect(get(ip)).rejects.toMatchObject({ status: 429 });

		// Another address still has its own allowance.
		expect(await statusOf(get())).not.toBe(429);
	});

	// An IPv6 customer is handed a /64, so the exact address is 2^64 buckets
	// for one subscriber: the allowance belongs to the /64.
	it('counts two addresses in one IPv6 /64 as one', async () => {
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const network = `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;
		const neighbour = `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;
		for (const prefix of [network, neighbour]) {
			const groups = prefix.split(':').map((group) => parseInt(group, 16).toString(16));
			rateLimitKeys.push(rateLimitKey('public-pack:ip', `${groups.join(':')}::/64`));
		}

		for (let attempt = 0; attempt < 10; attempt++) {
			expect(await statusOf(get(`${network}::${attempt + 1}`))).not.toBe(429);
		}
		await expect(get(`${network}:ffff:ffff:ffff:ffff`)).rejects.toMatchObject({ status: 429 });

		// The next /64 is somebody else.
		expect(await statusOf(get(`${neighbour}::1`))).not.toBe(429);
	});

	// The archive stays in memory until the last byte has left, so the one slot
	// that bounds the pack's memory is held for as long. Released when the
	// archive was built, every request that never read its answer kept an
	// archive of its own.
	it('holds its slot while the archive is unread, and answers busy meanwhile', async () => {
		const { claimPublicPackSlot } = await import('../../src/lib/server/delivery/bundle');
		const file = await listedFile(`pack-${randomUUID()}.pdf`);

		const unread = await get();
		expect(unread.status).toBe(200);
		await expect(get()).rejects.toMatchObject({ status: 303, location: '/de?pack=busy' });
		// The refused one recorded nothing: one event, the first request's.
		expect(await downloadEvents([file.fileId])).toHaveLength(1);

		await unread.arrayBuffer();
		const release = claimPublicPackSlot();
		expect(release).not.toBeNull();
		release?.();
	});

	it('frees its slot when the download is abandoned', async () => {
		await listedFile(`pack-${randomUUID()}.pdf`);

		const abandoned = await get();
		expect(abandoned.status).toBe(200);
		await expect(get()).rejects.toMatchObject({ status: 303, location: '/de?pack=busy' });

		await abandoned.body!.cancel();
		const next = await get();
		expect(next.status).toBe(200);
		await next.body!.cancel();
	});

	it('sends the visitor back to the home page while its own pool is full', async () => {
		const { PUBLIC_PACK_CONCURRENCY, claimPublicPackSlot } =
			await import('../../src/lib/server/delivery/bundle');
		const file = await listedFile(`pack-${randomUUID()}.pdf`);

		const held = Array.from({ length: PUBLIC_PACK_CONCURRENCY }, () => claimPublicPackSlot());
		try {
			await expect(get()).rejects.toMatchObject({ status: 303, location: '/de?pack=busy' });
			expect(await downloadEvents([file.fileId])).toHaveLength(0);
		} finally {
			for (const release of held) release?.();
		}
	});
	// Anonymous traffic must never make a requester's granted "Download all"
	// answer busy: the public pack builds in a pool of its own.
	it('leaves the gated bundle its slots while the public pool is full', async () => {
		const { PUBLIC_PACK_CONCURRENCY, claimPublicPackSlot } =
			await import('../../src/lib/server/delivery/bundle');
		const { GET: all } = await import('../../src/routes/(portal)/access/documents/all/+server');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		const held = Array.from({ length: PUBLIC_PACK_CONCURRENCY }, () => claimPublicPackSlot());
		try {
			expect(held.every(Boolean)).toBe(true);
			const response = await all(
				fakeRequestEvent({
					params: {},
					locals: { locale: 'de', requester: holder },
					clientAddress: await address('download-all:ip')
				}) as Parameters<typeof all>[0]
			);
			expect(response.status).toBe(200);
			await response.body!.cancel();
		} finally {
			for (const release of held) release?.();
		}
	});

	// Every page URL carries its locale, and the hooks give an unprefixed path a
	// negotiated one: without a refusal here `/documents/pack` would build the
	// pack too, outside the path `robots.txt` disallows and varying by
	// `Accept-Language` with nothing saying so.
	it('answers 404 without a locale in the path', async () => {
		const { POST } = await import('../../src/routes/(portal)/documents/pack/+server');
		const file = await listedFile(`pack-${randomUUID()}.pdf`);
		const unprefixed = async () =>
			fakeRequestEvent({
				params: {},
				locals: { locale: 'de', pathLocale: null, requester: null },
				clientAddress: await address('public-pack:ip')
			}) as Parameters<typeof POST>[0];

		// The same file is served under its locale, so the 404 is the path's.
		expect(await statusOf(get())).toBe(200);
		expect(await statusOf(POST(await unprefixed()))).toBe(404);
		expect(await downloadEvents([file.fileId])).toHaveLength(1);
	});

	// A scanner, a link preview or a prefetch follows links and sends GET, and
	// SvelteKit answers HEAD with GET: either would build an archive and record
	// every file as downloaded. Only the home page's form sends POST.
	it.each(['GET', 'HEAD'] as const)(
		'answers %s with 405, building, recording and counting nothing',
		async (method) => {
			const route = await import('../../src/routes/(portal)/documents/pack/+server');
			const { rateLimit } = await import('../../src/lib/server/db/schema');
			const file = await listedFile(`pack-${randomUUID()}.pdf`);
			const ip = await address('public-pack:ip');

			const response = await route[method](
				fakeRequestEvent({
					params: {},
					locals: { locale: 'de', pathLocale: 'de', requester: null },
					clientAddress: ip
				}) as Parameters<(typeof route)[typeof method]>[0]
			);
			expect(response.status).toBe(405);
			expect(response.headers.get('allow')).toBe('POST');
			expect(response.headers.get('set-cookie')).toBeNull();

			// The same file and address are served by POST, so what was refused was
			// the method: one event, and the limiter row holds that one request.
			expect(await statusOf(get(ip))).toBe(200);
			expect(await downloadEvents([file.fileId])).toHaveLength(1);
			const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
			const { limiterAddress } = await import('../../src/lib/server/http/client-ip');
			const [row] = await (
				await db()
			)
				.select({ count: rateLimit.count })
				.from(rateLimit)
				.where(eq(rateLimit.key, rateLimitKey('public-pack:ip', limiterAddress(ip))));
			expect(row?.count).toBe(1);
		}
	);
});

// Only a POST builds the pack; the Disallow line is kept as a second fence, so a
// crawler does not even queue the path.
describe('robots.txt', () => {
	it('disallows the public pack in every locale', async () => {
		const { GET } = await import('../../src/routes/robots.txt/+server');
		const response = await GET({ setHeaders: () => {} } as unknown as Parameters<typeof GET>[0]);
		const body = await response.text();
		expect(body.split('\n')).toContain('Disallow: /*/documents/pack');
	});
});
