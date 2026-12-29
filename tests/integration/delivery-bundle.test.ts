import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, get as httpGet, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setResponse } from '@sveltejs/kit/node';
import { and, eq, inArray } from 'drizzle-orm';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { nullStorage } from '../helpers/auditsink';
import { blankPdf, drawnText } from '../helpers/pdf';
import { trailerId } from '../helpers/pdf-runs';
import { fakeRequestEvent } from '../helpers/request-event';
import { inDays, SeededRows, seedAgreement, seedInertGrant, seedStaff } from '../setup/fixtures';
import type { Db } from '../../src/lib/server/db';
import type { recordDownload as RecordDownload } from '../../src/lib/server/delivery/serve';
import { storedEntries, unzip } from '../helpers/zip';

const recordFault = vi.hoisted(() => ({ current: null as typeof RecordDownload | null }));

// The pack covers every listed document and fails if one object is missing, as other files' rows are.
// This cuts the real list down to these categories.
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

const stampFault = vi.hoisted(() => ({ current: null as (() => void) | null }));

vi.mock('../../src/lib/server/pdf/pool', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/lib/server/pdf/pool')>();
	return {
		...actual,
		runPdfJob: async (...args: Parameters<typeof actual.runPdfJob>) => {
			stampFault.current?.();
			return actual.runPdfJob(...args);
		}
	};
});

const diskFault = vi.hoisted(() => ({ current: null as ((write: number) => void) | null }));

vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return {
		...actual,
		open: async (...args: Parameters<typeof actual.open>) => {
			const file = await actual.open(...args);
			const write = file.write.bind(file) as (...args: unknown[]) => unknown;
			let writes = 0;
			file.write = (async (...input: unknown[]) => {
				diskFault.current?.(++writes);
				return write(...input);
			}) as typeof file.write;
			return file;
		}
	};
});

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

async function address(scope: string): Promise<string> {
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const ip = `198.51.100.${rateLimitKeys.length + 1}`;
	rateLimitKeys.push(rateLimitKey(scope, ip));
	return ip;
}

async function revoke(grantId: string): Promise<void> {
	const { revokeGrant } = await import('../../src/lib/server/access/grants');
	const handle = await db();
	const staffId = await seedStaff(handle);
	staff.push(staffId);
	await revokeGrant(handle, grantId, { staffId });
}

async function db(): Promise<Db> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	return getDb();
}

afterAll(async () => {
	const { rateLimit, staffUser } = await import('../../src/lib/server/db/schema');
	const handle = await db();
	// Grants first, inside `cleanUp`: a revoked one names its staff member.
	await seeded.cleanUp(handle);
	if (staff.length > 0) await handle.delete(staffUser).where(inArray(staffUser.id, staff));
	if (rateLimitKeys.length > 0) {
		await handle.delete(rateLimit).where(inArray(rateLimit.key, rateLimitKeys));
	}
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

async function accessOf(requesterId: string) {
	const { resolveAccess } = await import('../../src/lib/server/access/resolve');
	return resolveAccess(await db(), requesterId, { locales: ['de', 'en'] });
}

async function seedFile(
	input: {
		filename?: string;
		locale?: string;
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
			locale: input.locale ?? 'de',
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
	const result = await bundleReadyDocuments(await db(), {
		requester: holder,
		locale: 'de',
		fileIds,
		tiers: TIERS,
		ip: '203.0.113.9',
		ua: 'bundle-test',
		at
	});
	if (result === null) return null;
	if (typeof result === 'string') throw new Error(`refused: ${result}`);
	const bytes = new Uint8Array(await new Response(result.body).arrayBuffer());
	expect(bytes.byteLength).toBe(result.size);
	return { bytes };
}

/** A spool gives its room back only once its file is closed, so all of it is free only then. */
async function expectNothingHeld(): Promise<void> {
	const { BUNDLE_CONCURRENCY, claimBundleSlot } =
		await import('../../src/lib/server/delivery/bundle');
	const { openSpool, SPOOL_MAX_BYTES } = await import('../../src/lib/server/delivery/spool');
	await vi.waitFor(async () => {
		const spool = await openSpool(SPOOL_MAX_BYTES);
		await spool?.close();
		expect(spool).not.toBeNull();
	});

	const held = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
	for (const release of held) release?.();
	expect(held.every(Boolean)).toBe(true);
}

/** As in a container whose file system is read-only. */
async function withoutTemporaryFiles<T>(run: () => Promise<T>): Promise<T> {
	const before = process.env.TMPDIR;
	process.env.TMPDIR = join(import.meta.filename, 'none');
	const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		return await run();
	} finally {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		logged.mockRestore();
	}
}

describe('bundleReadyDocuments', () => {
	it('zips every granted file, watermarked, with one download event each', async () => {
		const holder = await seedHolder();
		const first = await seedFile({ filename: 'first.pdf' });
		const second = await seedFile({ filename: 'second.pdf' });
		await grant(holder, [first.documentId, second.documentId]);

		const result = await bundle(holder, [first.fileId, second.fileId]);
		expect(result).not.toBeNull();

		const entries = await unzip(result!.bytes);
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

	it.each([
		['from disk', <T>(run: () => Promise<T>) => run()],
		['from memory', withoutTemporaryFiles]
	])('writes the entries JSZip writes for the same files, %s', async (_, mode) => {
		const holder = await seedHolder();
		const files: Awaited<ReturnType<typeof seedFile>>[] = [];
		for (const filename of ['zuletzt.pdf', 'Pr\u00fcfbericht.pdf', 'policy.pdf', 'Policy.pdf']) {
			files.push(await seedFile({ filename }));
		}
		await grant(
			holder,
			files.map((file) => file.documentId)
		);
		const at = new Date('2026-11-02T23:41:37.000Z');

		const result = await mode(() =>
			bundle(
				holder,
				files.map((file) => file.fileId),
				at
			)
		);
		const entries = Object.entries(await unzip(result!.bytes));
		expect(entries.map(([name]) => name)).toEqual([
			'zuletzt.pdf',
			'Pr\u00fcfbericht.pdf',
			'policy.pdf',
			'Policy (2).pdf'
		]);

		const reference = new JSZip();
		for (const [name, bytes] of entries) {
			reference.file(name, bytes, { date: at, compression: 'STORE' });
		}
		expect(storedEntries(result!.bytes)).toEqual(
			storedEntries(await reference.generateAsync({ type: 'uint8array' }))
		);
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

	// The second file is revoked, so one was already delivered when the bundle is refused.
	it('refuses the whole bundle when access to a later file lapses before delivery', async () => {
		const { grantedDocumentList, readyFileIds } =
			await import('../../src/lib/server/access/your-documents');
		const handle = await db();
		const holder = await seedHolder();
		const first = await seedFile({ position: 0 });
		const second = await seedFile({ position: 1 });
		await grant(holder, [first.documentId]);
		const lapsing = await grant(holder, [second.documentId]);

		const { documents } = await grantedDocumentList(handle, await accessOf(holder.id), {
			locale: 'de'
		});
		const ready = readyFileIds(documents);
		expect(ready).toEqual([first.fileId, second.fileId]);

		await revoke(lapsing);

		expect(await bundle(holder, ready)).toBeNull();
		expect(await downloadEvents(ready)).toHaveLength(0);
	});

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
		expect(Object.keys(await unzip(result!.bytes))).toEqual(['policy.pdf', 'Policy (2).pdf']);
	});

	it('writes a hostile filename as a safe entry name', async () => {
		const holder = await seedHolder();
		const names = [
			'../../etc/passwd',
			'report\nfinal.pdf',
			// A right-to-left override makes `invoice\u202Efdp.exe` display as "invoiceexe.pdf".
			'invoice\u202Efdp\u0085.exe',
			`${'a'.repeat(396)}.pdf`,
			'notes.pdf. . .',
			// One name composed and decomposed: the same once normalised.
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
		expect(Object.keys(await unzip(result!.bytes))).toEqual([
			'passwd',
			'reportfinal.pdf',
			'invoicefdp.exe',
			`${'a'.repeat(176)}.pdf`,
			'notes.pdf',
			'Pr\u00fcfbericht.pdf',
			'Pr\u00fcfbericht (2).pdf'
		]);
	});

	it('returns null and records nothing when the files pass the size ceiling', async () => {
		const { deliverGatedFile } = await import('../../src/lib/server/delivery/serve');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		// The ceiling admits one stamped file and not two.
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

	it('fails whole and records nothing when a later file cannot be stamped', async () => {
		const { PdfWorkerFailed } = await import('../../src/lib/server/pdf/pool');
		const holder = await seedHolder();
		const first = await seedFile();
		const second = await seedFile();
		await grant(holder, [first.documentId, second.documentId]);

		let calls = 0;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		stampFault.current = () => {
			if (++calls === 2) throw new PdfWorkerFailed('The PDF took over 60000 ms.');
		};
		try {
			await expect(bundle(holder, [first.fileId, second.fileId])).rejects.toBeInstanceOf(
				PdfWorkerFailed
			);
		} finally {
			stampFault.current = null;
			logged.mockRestore();
		}
		expect(calls).toBe(2);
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

		let calls = 0;
		recordFault.current = async (handle, file, ctx) => {
			if (++calls === 2) throw new Error('audit write failed');
			return recordDownload(handle, file, ctx);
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

	it('hands out nothing to a person erased while the archive was built', async () => {
		const { recordDownload } = await vi.importActual<
			typeof import('../../src/lib/server/delivery/serve')
		>('../../src/lib/server/delivery/serve');
		const holder = await seedHolder();
		const file = await seedFile();
		await grant(holder, [file.documentId]);
		const staffUserId = await seedStaff(await db());
		staff.push(staffUserId);

		recordFault.current = async (handle, delivered, ctx) => {
			const { purgeRequester } = await import('../../src/lib/server/purge');
			await purgeRequester(await db(), {
				requesterId: holder.id,
				staffUserId,
				ip: null,
				storage: nullStorage
			});
			return recordDownload(handle, delivered, ctx);
		};
		try {
			expect(await bundle(holder, [file.fileId])).toBeNull();
		} finally {
			recordFault.current = null;
		}
		expect(await downloadEvents([file.fileId])).toHaveLength(0);
	});

	it('gives each copy its own delivery id, the one its event records', async () => {
		const holder = await seedHolder();
		const first = await seedFile({ filename: 'first.pdf' });
		const second = await seedFile({ filename: 'second.pdf' });
		await grant(holder, [first.documentId, second.documentId]);
		const at = new Date('2026-11-02T10:00:00.000Z');

		const one = await unzip((await bundle(holder, [first.fileId, second.fileId], at))!.bytes);
		const events = await downloadEvents([first.fileId, second.fileId]);
		const recorded = (fileId: string) =>
			(events.find((event) => event.subjectId === fileId)!.meta as { deliveryId: string })
				.deliveryId;

		const firstId = trailerId(await PDFDocument.load(one['first.pdf']!));
		expect(firstId).toMatch(/^[0-9a-f]{32}$/);
		expect(firstId).toBe(recorded(first.fileId));
		expect(trailerId(await PDFDocument.load(one['second.pdf']!))).toBe(recorded(second.fileId));
		expect(firstId).not.toBe(recorded(second.fileId));

		const two = await unzip((await bundle(holder, [first.fileId], at))!.bytes);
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

describe('timedBody', () => {
	const bytes = Uint8Array.from({ length: 200 * 1024 }, (_, index) => index % 251);

	async function bodyOf(release: () => void, deadlineMs?: number) {
		const { pieces, timedBody } = await import('../../src/lib/server/delivery/slots');
		return timedBody(pieces(bytes), bytes.byteLength, release, deadlineMs);
	}

	it('hands the archive out a piece at a time and frees the slot with the last', async () => {
		const release = vi.fn();
		const reader = (await bodyOf(release)).getReader();

		const first = await reader.read();
		expect(first.value!.byteLength).toBe(64 * 1024);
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
		const release = vi.fn();
		const reader = (await bodyOf(release)).getReader();
		await reader.read();
		expect(release).not.toHaveBeenCalled();

		await reader.cancel();
		expect(release).toHaveBeenCalledTimes(1);
	});

	it('fails the download and frees the slot when the deadline passes unread', async () => {
		const release = vi.fn();
		const reader = (await bodyOf(release, 20)).getReader();
		await reader.read();
		expect(release).not.toHaveBeenCalled();

		await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
		await expect(reader.read()).rejects.toThrow('not read in time');
		await reader.cancel().catch(() => {});
		expect(release).toHaveBeenCalledTimes(1);
	});

	it('closes what it was reading when the reader gives up, and when the source fails', async () => {
		const { timedBody } = await import('../../src/lib/server/delivery/slots');
		const closed = vi.fn();
		async function* source(fails: boolean) {
			try {
				yield Uint8Array.of(1);
				if (fails) throw new Error('the storage went away');
				yield Uint8Array.of(2);
			} finally {
				closed();
			}
		}

		const abandoned = timedBody(source(false), 2).getReader();
		await abandoned.read();
		await abandoned.cancel();
		await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));

		const broken = timedBody(source(true), 2).getReader();
		await broken.read();
		await expect(broken.read()).rejects.toThrow('went away');
		expect(closed).toHaveBeenCalledTimes(2);
	});

	it('allows a slow line the time the ceiling needs, and a small archive far less', async () => {
		const { BUNDLE_MAX_BYTES } = await import('../../src/lib/server/delivery/bundle');
		const { sendDeadlineMs } = await import('../../src/lib/server/delivery/slots');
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
		const [cjk, emoji, suffixed] = entryNames([
			`${'信'.repeat(100)}.pdf`,
			`${'😀'.repeat(60)}.pdf`,
			`${'信'.repeat(100)}.pdf`
		]);

		expect(cjk).toBe(`${'信'.repeat(58)}.pdf`);
		expect(bytes(cjk!)).toBeLessThanOrEqual(180);
		expect(emoji).toBe(`${'😀'.repeat(44)}.pdf`);
		// With the u flag this matches only half a surrogate pair.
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
		const { accessGroup, documentGroup } = await import('../../src/lib/server/db/schema');
		const [group] = await handle
			.insert(accessGroup)
			.values({ slug: `bundle-gate-${randomUUID().slice(0, 8)}`, ndaTemplateId: templateId })
			.returning({ id: accessGroup.id });
		seeded.groups.push(group!.id);
		await handle
			.insert(documentGroup)
			.values({ documentId: waiting.documentId, groupId: group!.id });

		const granted = await grantedDocumentList(handle, await accessOf(holder.id), { locale: 'de' });
		expect(readyFileIds(granted.documents)).toEqual([ready.fileId]);
		expect(
			(await heldBackDocumentList(handle, await accessOf(holder.id), { locale: 'de' })).waiting.map(
				(row) => row.documentId
			)
		).toEqual([waiting.documentId]);
	});
});

describe('the end date the page states', () => {
	it('ends together only when every document ends on the same day', async () => {
		const { grantedDocumentList } = await import('../../src/lib/server/access/your-documents');
		const handle = await db();
		const options = { locale: 'de' };

		const together = await seedHolder();
		const a = await seedFile();
		const b = await seedFile();
		const noon = new Date(Date.UTC(2031, 0, 15, 12, 0));
		await grant(together, [a.documentId], noon);
		await grant(together, [b.documentId], new Date(noon.getTime() + 5 * 60_000));
		expect(await grantedDocumentList(handle, await accessOf(together.id), options)).toMatchObject({
			expiresAt: noon,
			endsTogether: true
		});

		const apart = await seedHolder();
		const c = await seedFile();
		const d = await seedFile();
		await grant(apart, [c.documentId], noon);
		await grant(apart, [d.documentId], new Date(noon.getTime() + 2 * 86_400_000));
		expect(await grantedDocumentList(handle, await accessOf(apart.id), options)).toMatchObject({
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
		expect(Object.keys(await unzip(body))).toHaveLength(2);
	});

	it('packs a file that exists only in another language too', async () => {
		const holder = await seedHolder();
		const own = await seedFile({ filename: 'eigene.pdf' });
		const other = await seedFile({ filename: 'other.pdf', locale: 'en' });
		await grant(holder, [own.documentId, other.documentId]);

		const response = await get(holder);
		const entries = await unzip(new Uint8Array(await response.arrayBuffer()));
		expect(Object.keys(entries).sort()).toEqual(['eigene.pdf', 'other.pdf']);
		expect(await downloadEvents([own.fileId, other.fileId])).toHaveLength(2);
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

	describe('while archives are unread', () => {
		async function unreadArchives() {
			const { BUNDLE_CONCURRENCY } = await import('../../src/lib/server/delivery/bundle');
			const files = [await seedFile(), await seedFile()];
			const ready = async () => {
				const holder = await seedHolder();
				await grant(
					holder,
					files.map((file) => file.documentId)
				);
				return holder;
			};
			const unread: Response[] = [];
			for (let slot = 0; slot < BUNDLE_CONCURRENCY; slot++) unread.push(await get(await ready()));
			expect(unread.map((response) => response.status)).toEqual(unread.map(() => 200));
			return { unread, ready };
		}

		it('serves the next person, since a slot is held only until the archive is on disk', async () => {
			const { unread, ready } = await unreadArchives();

			const next = await get(await ready());
			expect(next.status).toBe(200);
			expect(Object.keys(await unzip(new Uint8Array(await next.arrayBuffer())))).toHaveLength(2);

			for (const response of unread) {
				const body = new Uint8Array(await response.arrayBuffer());
				expect(Object.keys(await unzip(body))).toHaveLength(2);
			}
			await expectNothingHeld();
		});

		it('keeps the slot of an archive in memory until it is read', async () => {
			await withoutTemporaryFiles(async () => {
				const { unread, ready } = await unreadArchives();
				await expect(get(await ready())).rejects.toMatchObject({
					status: 303,
					location: '/de/access?bundle=busy'
				});
				for (const response of unread) await response.arrayBuffer();
			});
			await expectNothingHeld();
		});
	});

	describe('the disk an archive takes', () => {
		async function ready() {
			const holder = await seedHolder();
			const files = [await seedFile(), await seedFile()];
			await grant(
				holder,
				files.map((file) => file.documentId)
			);
			return { holder, fileIds: files.map((file) => file.fileId) };
		}

		it('answers busy and records nothing while there is no room, then serves', async () => {
			const { openSpool, SPOOL_MAX_BYTES } = await import('../../src/lib/server/delivery/spool');
			const { holder, fileIds } = await ready();

			const full = await openSpool(SPOOL_MAX_BYTES);
			await expect(get(holder)).rejects.toMatchObject({
				status: 303,
				location: '/de/access?bundle=busy'
			});
			expect(await downloadEvents(fileIds)).toHaveLength(0);
			await full!.close();

			const response = await get(holder);
			expect(response.status).toBe(200);
			await response.arrayBuffer();
			await expectNothingHeld();
		});

		it('is free after a download that is cancelled halfway', async () => {
			const { holder } = await ready();
			const reader = (await get(holder)).body!.getReader();
			await reader.read();
			await reader.read();
			await reader.cancel();
			await expectNothingHeld();
		});

		it('is free after a download that is not read in time', async () => {
			const { sendDeadlineMs } = await import('../../src/lib/server/delivery/slots');
			const { holder } = await ready();
			const timers = vi.spyOn(globalThis, 'setTimeout');
			try {
				const response = await get(holder);
				const deadline = sendDeadlineMs(Number(response.headers.get('content-length')));
				const [expire] = timers.mock.calls.find(([, ms]) => ms === deadline)!;
				(expire as () => void)();
				await expect(response.arrayBuffer()).rejects.toThrow('not read in time');
			} finally {
				timers.mockRestore();
			}
			await expectNothingHeld();
			await (await get(holder)).body!.cancel();
		});

		it('is free after a download that cannot be recorded', async () => {
			const { holder, fileIds } = await ready();
			recordFault.current = async () => {
				throw new Error('audit write failed');
			};
			try {
				await expect(get(holder)).rejects.toThrow('audit write failed');
			} finally {
				recordFault.current = null;
			}
			expect(await downloadEvents(fileIds)).toHaveLength(0);
			await expectNothingHeld();
		});

		it('still sends the whole archive when it is full, and holds the slot meanwhile', async () => {
			const { BUNDLE_CONCURRENCY, claimBundleSlot } =
				await import('../../src/lib/server/delivery/bundle');
			const { holder, fileIds } = await ready();
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			diskFault.current = (write) => {
				if (write === 2) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
			};
			let response: Response;
			try {
				response = await get(holder);
			} finally {
				diskFault.current = null;
				logged.mockRestore();
			}

			const others = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
			for (const release of others) release?.();
			expect(others.filter(Boolean)).toHaveLength(BUNDLE_CONCURRENCY - 1);

			const entries = await unzip(new Uint8Array(await response.arrayBuffer()));
			expect(Object.keys(entries)).toHaveLength(2);
			for (const bytes of Object.values(entries)) {
				expect(await drawnText(bytes)).toContain(holder.email);
			}
			expect(await downloadEvents(fileIds)).toHaveLength(2);
			await expectNothingHeld();
		});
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

		// A leaked slot would leave this one short.
		const held = Array.from({ length: BUNDLE_CONCURRENCY }, () => claimBundleSlot());
		try {
			expect(held.every(Boolean)).toBe(true);
		} finally {
			for (const release of held) release?.();
		}
	});

	describe('one archive per person at a time', () => {
		const running = { status: 303, location: '/de/access?bundle=running' };

		async function ready() {
			const holder = await seedHolder();
			const files = [await seedFile(), await seedFile()];
			await grant(
				holder,
				files.map((file) => file.documentId)
			);
			return { holder, files };
		}

		it('refuses a second start until the first is read, and leaves others the other place', async () => {
			const { holder, files } = await ready();
			const other = await ready();

			const first = await get(holder);
			await expect(get(holder)).rejects.toMatchObject(running);
			expect(await downloadEvents(files.map((file) => file.fileId))).toHaveLength(2);

			const theirs = await get(other.holder);
			expect(theirs.status).toBe(200);
			await theirs.arrayBuffer();

			await first.arrayBuffer();
			const again = await get(holder);
			expect(again.status).toBe(200);
			await again.arrayBuffer();
		});

		it('takes one of two starts made at the same moment', async () => {
			const { holder } = await ready();

			const outcomes = await Promise.allSettled([get(holder), get(holder)]);

			const served = outcomes.filter((outcome) => outcome.status === 'fulfilled');
			const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
			expect(served).toHaveLength(1);
			expect(refused.map((outcome) => outcome.reason)).toMatchObject([running]);
			await served[0]!.value.body!.cancel();
		});

		it('frees the place at once when the download is cancelled', async () => {
			const { holder } = await ready();

			const first = await get(holder);
			const reader = first.body!.getReader();
			await reader.read();
			await reader.cancel();

			const again = await get(holder);
			expect(again.status).toBe(200);
			await again.body!.cancel();
		});

		it('frees the place when the archive cannot be built', async () => {
			const { holder } = await ready();

			recordFault.current = async () => {
				throw new Error('audit write failed');
			};
			try {
				await expect(get(holder)).rejects.toThrow('audit write failed');
			} finally {
				recordFault.current = null;
			}

			const again = await get(holder);
			expect(again.status).toBe(200);
			await again.body!.cancel();
		});

		it('spends no allowance on a start it refuses', async () => {
			const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
			const { holder } = await ready();
			rateLimitKeys.push(rateLimitKey('download-all:requester', holder.id));

			const first = await get(holder);
			for (let attempt = 0; attempt < 12; attempt++) {
				await expect(get(holder)).rejects.toMatchObject(running);
			}
			await first.arrayBuffer();

			const again = await get(holder);
			expect(again.status).toBe(200);
			await again.body!.cancel();
		});

		it('frees the place when the deadline passes, and when the connection closes', async () => {
			const { pieces, slotPool, timedBody } = await import('../../src/lib/server/delivery/slots');
			const claim = slotPool(2);
			const bytes = new Uint8Array(64 * 1024 * 1024);

			const unread = timedBody(pieces(bytes), bytes.byteLength, claim('person')!, 20);
			expect(claim('person')).toBeNull();
			await vi.waitFor(() => expect(claim.holds('person')).toBe(false));
			await unread.cancel().catch(() => {});

			const server = createServer((_, response) => {
				const body = timedBody(pieces(bytes), bytes.byteLength, claim('person')!);
				void setResponse(response, new Response(body));
			});
			await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
			try {
				const { port } = server.address() as AddressInfo;
				const response = await new Promise<IncomingMessage>((answered) =>
					httpGet({ host: '127.0.0.1', port }, answered)
				);
				await new Promise((some) => response.once('data', some));
				response.pause();
				expect(claim.holds('person')).toBe(true);

				response.destroy();
				await vi.waitFor(() => expect(claim.holds('person')).toBe(false));
			} finally {
				server.close();
			}
		});
	});
});

describe('packPublicDocuments', () => {
	async function pack(fileIds: string[], maxBytes?: number) {
		const { packPublicDocuments } = await import('../../src/lib/server/delivery/bundle');
		const result = await packPublicDocuments(await db(), {
			fileIds,
			ip: '203.0.113.9',
			ua: 'pack-test',
			maxBytes
		});
		if (!result) return null;
		const bytes = new Uint8Array(await new Response(result.body).arrayBuffer());
		expect(bytes.byteLength).toBe(result.size);
		return { bytes };
	}

	it('zips every public file untouched, with one unwatermarked event each', async () => {
		const { getStorage } = await import('../../src/lib/server/storage');
		const first = await seedFile({ tier: 'public', filename: 'first.pdf' });
		const second = await seedFile({ tier: 'public', filename: 'second.pdf' });

		const result = await pack([first.fileId, second.fileId]);
		expect(result).not.toBeNull();

		const entries = await unzip(result!.bytes);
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
			return recordDownload(handle, file, ctx);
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
	// The array itself, not a copy: it grows as the cases seed.
	beforeAll(() => {
		packListing.categories = seeded.categories;
	});
	afterAll(() => {
		packListing.categories = null;
	});

	async function listedFile(
		filename: string,
		tier: 'public' | 'request' = 'public',
		locale = 'de'
	) {
		const { document, documentCategoryTranslation, documentTranslation } =
			await import('../../src/lib/server/db/schema');
		const handle = await db();
		const file = await seedFile({ tier, filename, locale });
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

	async function statusOf(outcome: Response | Promise<Response>): Promise<number> {
		const settled = await Promise.resolve(outcome).catch((cause: { status: number }) => cause);
		if (settled instanceof Response) await settled.body?.cancel();
		return settled.status;
	}

	it('serves every listed public file, not cacheable, and leaves gated ones out', async () => {
		const first = await listedFile(`pack-${randomUUID()}.pdf`);
		const second = await listedFile(`pack-${randomUUID()}.pdf`);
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

		const names = Object.keys(await unzip(body));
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

	it('holds a file that exists only in another enabled language', async () => {
		const { fileId } = await listedFile(`pack-${randomUUID()}.pdf`, 'public', 'en');

		await (await get()).arrayBuffer();
		expect(await downloadEvents([fileId])).toHaveLength(1);
	});

	// The list never loads a gated file, so only a hand-made row reaches the function's own tier check.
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

	it('refuses the eleventh pack in an hour from one address', async () => {
		const ip = await address('public-pack:ip');
		for (let attempt = 0; attempt < 10; attempt++) {
			expect(await statusOf(get(ip))).not.toBe(429);
		}
		await expect(get(ip)).rejects.toMatchObject({ status: 429 });

		expect(await statusOf(get())).not.toBe(429);
	});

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

		expect(await statusOf(get(`${neighbour}::1`))).not.toBe(429);
	});

	it('serves everyone else while any number of readers hold theirs unread', async () => {
		const file = await listedFile(`pack-${randomUUID()}.pdf`);

		const unread = [];
		for (let reader = 0; reader < 5; reader++) {
			const response = await get();
			expect(response.status).toBe(200);
			unread.push(response);
		}

		const response = await get();
		expect(response.status).toBe(200);
		const body = new Uint8Array(await response.arrayBuffer());
		expect(Object.keys(await unzip(body)).length).toBeGreaterThan(0);
		expect(await downloadEvents([file.fileId])).toHaveLength(6);

		for (const stalled of unread) await stalled.body!.cancel();
	});

	it('answers 404 without a locale in the path', async () => {
		const { POST } = await import('../../src/routes/(portal)/documents/pack/+server');
		const file = await listedFile(`pack-${randomUUID()}.pdf`);
		const unprefixed = async () =>
			fakeRequestEvent({
				params: {},
				locals: { locale: 'de', pathLocale: null, requester: null },
				clientAddress: await address('public-pack:ip')
			}) as Parameters<typeof POST>[0];

		expect(await statusOf(get())).toBe(200);
		expect(await statusOf(POST(await unprefixed()))).toBe(404);
		expect(await downloadEvents([file.fileId])).toHaveLength(1);
	});

	// Link previews and prefetches send GET, and SvelteKit answers HEAD with GET.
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

describe('robots.txt', () => {
	it('disallows the public pack in every locale', async () => {
		const { GET } = await import('../../src/routes/robots.txt/+server');
		const response = await GET({ setHeaders: () => {} } as unknown as Parameters<typeof GET>[0]);
		const body = await response.text();
		expect(body.split('\n')).toContain('Disallow: /*/documents/pack');
	});
});
