import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { objectStreamPdf } from '../helpers/bombs';
import { busyShare } from '../helpers/event-loop';
import { blankPdf } from '../helpers/pdf';
import { fakeRequestEvent } from '../helpers/request-event';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';
import { seedDocument, seedRequester } from '../setup/fixtures';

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

// The singletons read `process.env` on first call. Each file runs in its own fork.
beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'delivery-serve-'))
	});
});

const spans = recordingSpans();

async function seedFile(
	tier: 'public' | 'request',
	bytes?: Uint8Array
): Promise<{ fileId: string; documentId: string }> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { getStorage, newStorageKey } = await import('../../src/lib/server/storage');
	const { documentFile } = await import('../../src/lib/server/db/schema');

	const db = getDb();
	const documentId = await seedDocument(db, { slug: `serve-${randomUUID()}`, tier, file: false });

	const key = newStorageKey();
	const stored = await getStorage().put(key, bytes ?? (await blankPdf(3)));

	const [row] = await db
		.insert(documentFile)
		.values({
			documentId,
			locale: 'de',
			version: 1,
			storageKey: key,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			filename: 'policy.pdf',
			contentType: 'application/pdf',
			isCurrent: true
		})
		.returning({ id: documentFile.id });

	return { fileId: row!.id, documentId };
}

describe('the delivery span', () => {
	it('wraps the public stream, naming the tier and the stored size', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const { fileId } = await seedFile('public');

		const response = await serveDocumentFile(
			fakeRequestEvent({ params: { fileId }, locals: { locale: 'de' } }),
			{ tiers: ['public'], gated: false }
		);

		expect(response.status).toBe(200);

		const deliver = spans().filter((span) => span.name === 'document deliver');
		expect(deliver).toHaveLength(1);
		expect(deliver[0]?.attributes['document.tier']).toBe('public');
		expect(deliver[0]?.attributes['document.watermarked']).toBe(false);
		expect(deliver[0]?.attributes['document.size_bytes']).toBeGreaterThan(0);
		expectNoSensitiveAttributes(deliver[0]);
	});

	// The recipient checks sit here because `beforeEach` resets the exporter: alone they would see no spans.
	it('encloses the watermark span on the gated path, so the buffering is measurable', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { createGrant } = await import('../../src/lib/server/access/grants');

		const db = getDb();
		const { fileId, documentId } = await seedFile('request');
		const requesterId = await seedRequester(db, { email: `holder-${randomUUID()}@acme.example` });

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null
		});

		const response = await serveDocumentFile(
			fakeRequestEvent({
				params: { fileId },
				locals: {
					locale: 'de',
					requester: {
						id: requesterId,
						email: 'holder@acme.example',
						name: 'A Holder',
						company: 'Acme'
					}
				}
			}),
			{ tiers: ['request'], gated: true }
		);

		expect(response.status).toBe(200);
		// Read, so the download's slot is not held until its deadline.
		await response.arrayBuffer();

		const deliver = spans().find((span) => span.name === 'document deliver');
		const watermark = spans().find((span) => span.name === 'document watermark');
		expect(deliver).toBeDefined();
		expect(watermark).toBeDefined();
		expect(watermark?.parentSpanContext?.spanId).toBe(deliver?.spanContext().spanId);
		expect(deliver?.attributes['document.watermarked']).toBe(true);
		expect(watermark?.attributes['document.pages']).toBe(3);
		expect(watermark?.attributes['document.queued_ms']).toBeGreaterThanOrEqual(0);

		expectNoSensitiveAttributes(deliver, 'Acme', 'A Holder');
		expectNoSensitiveAttributes(watermark, 'Acme', 'A Holder');
	});

	it('ends the span when the stored object is missing', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { documentFile } = await import('../../src/lib/server/db/schema');

		const { fileId } = await seedFile('public');
		await getDb()
			.update(documentFile)
			.set({ storageKey: 'ff/ff/ffffffff-ffff-4fff-8fff-ffffffffffff' })
			.where(eq(documentFile.id, fileId));

		await expect(
			serveDocumentFile(fakeRequestEvent({ params: { fileId }, locals: { locale: 'de' } }), {
				tiers: ['public'],
				gated: false
			})
		).rejects.toMatchObject({ status: 404 });

		const deliver = spans().filter((span) => span.name === 'document deliver');
		expect(deliver).toHaveLength(1);
		expect(deliver[0]?.status.code).toBe(2);
	});
});

describe('a superseded file', () => {
	it('is not delivered by its old id, public or gated', async () => {
		const { serveDocumentFile, deliverPublicFile, deliverGatedFile } =
			await import('../../src/lib/server/delivery/serve');
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { documentFile } = await import('../../src/lib/server/db/schema');
		const { createGrant } = await import('../../src/lib/server/access/grants');
		const db = getDb();
		const supersede = (fileId: string) =>
			db.update(documentFile).set({ isCurrent: false }).where(eq(documentFile.id, fileId));

		const pub = await seedFile('public');
		expect(await deliverPublicFile(db, pub.fileId)).not.toBeNull();
		await supersede(pub.fileId);

		await expect(
			serveDocumentFile(
				fakeRequestEvent({ params: { fileId: pub.fileId }, locals: { locale: 'de' } }),
				{ tiers: ['public'], gated: false }
			)
		).rejects.toMatchObject({ status: 404 });
		expect(await deliverPublicFile(db, pub.fileId)).toBeNull();

		const gated = await seedFile('request');
		const requesterId = await seedRequester(db, { email: `stale-${randomUUID()}@acme.example` });
		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [gated.documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null
		});
		const input = {
			fileId: gated.fileId,
			requester: {
				id: requesterId,
				email: 'stale@acme.example',
				name: 'A Holder',
				company: 'Acme'
			},
			locale: 'de',
			tiers: ['request'] as const
		};
		expect(await deliverGatedFile(db, input)).not.toBeNull();
		await supersede(gated.fileId);
		expect(await deliverGatedFile(db, input)).toBeNull();
	});
});

describe('a stored file past the upload bound', () => {
	it('fails the gated download, names the file, and records nothing', async () => {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { createGrant } = await import('../../src/lib/server/access/grants');
		const { auditEvent } = await import('../../src/lib/server/db/schema');

		const db = getDb();
		const { fileId, documentId } = await seedFile('request', await objectStreamPdf(128));
		const requesterId = await seedRequester(db, { email: `holder-${randomUUID()}@acme.example` });
		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null
		});

		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(
			serveDocumentFile(
				fakeRequestEvent({
					params: { fileId },
					locals: {
						locale: 'de',
						requester: { id: requesterId, email: 'holder@acme.example', name: 'A', company: 'Acme' }
					}
				}),
				{ tiers: ['request'], gated: true }
			)
		).rejects.toThrow(`Stored file ${fileId} is refused for watermarking`);

		const events = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'document.downloaded'), eq(auditEvent.subjectId, fileId)));
		expect(events).toHaveLength(0);
		const line = logged.mock.calls.flat().join('\n');
		logged.mockRestore();
		expect(JSON.parse(line)).toMatchObject({ scope: 'delivery', fileId });
		expect(line).not.toContain('holder@acme.example');
	});
});

describe('watermarked downloads at once', () => {
	async function holder(bytes?: Uint8Array) {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { createGrant } = await import('../../src/lib/server/access/grants');
		const db = getDb();
		const { fileId, documentId } = await seedFile('request', bytes);
		const requesterId = await seedRequester(db, { email: `busy-${randomUUID()}@acme.example` });
		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			termDays: 30,
			expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: null
		});
		return {
			fileId,
			requester: { id: requesterId, email: 'b@acme.example', name: 'B', company: 'Acme' }
		};
	}

	async function get(
		input: Awaited<ReturnType<typeof holder>>,
		setHeaders?: (headers: Record<string, string>) => void
	) {
		const { serveDocumentFile } = await import('../../src/lib/server/delivery/serve');
		return serveDocumentFile(
			fakeRequestEvent({
				params: { fileId: input.fileId },
				locals: { locale: 'de', requester: input.requester },
				// Its own address, so the hourly limit is not what refuses.
				clientAddress: `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
				setHeaders
			}),
			{ tiers: ['request'], gated: true }
		);
	}

	/** Whether every slot is free: a slot leaked by any path leaves one short. */
	async function allFree(): Promise<boolean> {
		const { STAMP_CONCURRENCY, claimStampSlot } =
			await import('../../src/lib/server/delivery/serve');
		const held = Array.from({ length: STAMP_CONCURRENCY }, () => claimStampSlot());
		for (const release of held) release?.();
		return held.every(Boolean);
	}

	it('answers 503 with a Retry-After while every slot is held, and serves again after', async () => {
		const { STAMP_CONCURRENCY, claimStampSlot } =
			await import('../../src/lib/server/delivery/serve');
		const file = await holder();

		const held = Array.from({ length: STAMP_CONCURRENCY }, () => claimStampSlot());
		const headers: Record<string, string> = {};
		try {
			expect(held.every(Boolean)).toBe(true);
			await expect(get(file, (set) => Object.assign(headers, set))).rejects.toMatchObject({
				status: 503
			});
			expect(Number(headers['retry-after'])).toBeGreaterThan(0);
		} finally {
			for (const release of held) release?.();
		}

		const response = await get(file);
		expect(response.status).toBe(200);
		await response.arrayBuffer();
		expect(await allFree()).toBe(true);
	});

	it('lets nobody hold a slot by not reading what was stamped', async () => {
		// One requester asking for more than every slot and reading none of it
		// must not turn another requester's download into a 503.
		const { STAMP_CONCURRENCY } = await import('../../src/lib/server/delivery/serve');
		const hoarder = await holder();
		const other = await holder();

		const unread = [];
		for (let slot = 0; slot <= STAMP_CONCURRENCY; slot++) unread.push(await get(hoarder));
		expect(unread.map((response) => response.status)).toEqual(unread.map(() => 200));

		const response = await get(other);
		expect(response.status).toBe(200);
		await response.arrayBuffer();
		expect(await allFree()).toBe(true);

		for (const held of unread) await held.body?.cancel();
	});

	it('frees its slot when the download is refused', async () => {
		const file = await holder();

		await expect(get({ ...file, fileId: randomUUID() })).rejects.toMatchObject({ status: 404 });

		expect(await allFree()).toBe(true);
	});

	it('leaves the event loop free while a long document is stamped', async () => {
		const pdf = await PDFDocument.create();
		const font = await pdf.embedFont(StandardFonts.Helvetica);
		for (let page = 0; page < 300; page++) {
			pdf.addPage().drawText(`Page ${page}`, { x: 50, y: 700, size: 12, font });
		}
		const file = await holder(await pdf.save());
		// The first one compiles the route and starts the worker.
		await (await get(await holder())).body?.cancel();

		let response!: Response;
		const share = await busyShare(async () => (response = await get(file)));

		expect(response.status).toBe(200);
		await response.body?.cancel();
		expect(share).toBeLessThan(0.5);
	});

	it('records nothing and frees its slot when the worker fails', async () => {
		const { PdfWorkerFailed } = await import('../../src/lib/server/pdf/pool');
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { auditEvent } = await import('../../src/lib/server/db/schema');
		const file = await holder();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		stampFault.current = () => {
			throw new PdfWorkerFailed('The PDF worker crashed.');
		};
		try {
			await expect(get(file)).rejects.toBeInstanceOf(PdfWorkerFailed);
		} finally {
			stampFault.current = null;
			logged.mockRestore();
		}

		const recorded = () =>
			getDb().select().from(auditEvent).where(eq(auditEvent.subjectId, file.fileId));
		expect(await recorded()).toHaveLength(0);
		expect(await allFree()).toBe(true);

		const response = await get(file);
		expect(response.status).toBe(200);
		await response.body?.cancel();
		expect(await recorded()).toHaveLength(1);
	});
});
