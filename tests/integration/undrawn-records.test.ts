import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { ndaAcceptance, outboundEmail, requester, staffUser } from '../../src/lib/server/db/schema';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import {
	createTemplate,
	createVersion,
	publishVersion,
	setTemplateTranslation,
	setVersionBody
} from '../../src/lib/server/nda/templates';
import {
	countOverdueRecords,
	drawRecord,
	drawUndrawnRecords,
	listOverdueRecords,
	undrawnAmong
} from '../../src/lib/server/nda/undrawn';
import { purgeRequester } from '../../src/lib/server/purge';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { sweepStorage } from '../../src/lib/server/storage/sweep';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { failingInsert } from '../helpers/failing-insert';
import { drawnText } from '../helpers/pdf';
import { SeededRows, seedRequester, seedStaff } from '../setup/fixtures';

const STAFF = 'staff@undrawn.example';
const LOCALES = ['de', 'en'];
const DAY = 24 * 60 * 60 * 1000;

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let root: string;
let storage: StorageAdapter;
let staffUserId: string;
let earlierMail: string[];
const seeded = new SeededRows();

beforeAll(async () => {
	useTestConfig({ STAFF_NOTIFICATION_EMAIL: STAFF });
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);
	staffUserId = await seedStaff(db);
});

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'undrawn-'));
	storage = createLocalStorage(root);
	earlierMail = (await db.select({ id: outboundEmail.id }).from(outboundEmail)).map(({ id }) => id);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await cleanUpMail();
	if (seeded.requesters.length > 0) {
		await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, seeded.requesters));
	}
	await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await db.delete(staffUser).where(eq(staffUser.id, staffUserId));
	await close();
});

async function accepted(
	input: { ageSeconds?: number; de?: string; en?: string; signs?: 'de' | 'en' } = {}
) {
	const { ageSeconds = 0, de = 'Der Text.', en = 'The text.', signs = 'en' } = input;
	const templateId = await createTemplate(db, { slug: `undrawn-${randomUUID().slice(0, 8)}` });
	seeded.templates.push(templateId);
	await setTemplateTranslation(db, templateId, 'de', { name: 'Geheimhaltung', description: null });
	await setTemplateTranslation(db, templateId, 'en', { name: 'Secrecy', description: null });
	const { versionId } = await createVersion(db, templateId);
	const hashes = {
		de: (await setVersionBody(db, versionId, 'de', de)).sha256,
		en: (await setVersionBody(db, versionId, 'en', en)).sha256
	};
	await publishVersion(db, versionId, LOCALES);

	const email = `signer-${randomUUID()}@undrawn.example`;
	const requesterId = await seedRequester(db, { email });
	seeded.requesters.push(requesterId);
	const { acceptanceId } = await recordAcceptance(db, {
		requesterId,
		versionId,
		typedName: 'Łukasz Nowak',
		sha256: hashes[signs],
		ip: '203.0.113.9',
		ua: 'test',
		locales: LOCALES
	});
	await db
		.update(ndaAcceptance)
		.set({ acceptedAt: sql`now() - make_interval(secs => ${ageSeconds})` })
		.where(eq(ndaAcceptance.id, acceptanceId));
	return { acceptanceId, requesterId, email, sha256: hashes[signs] };
}

async function keyOf(acceptanceId: string): Promise<string | null> {
	const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
	return row!.recordPdfKey;
}

async function stored(): Promise<string[]> {
	const keys: string[] = [];
	for await (const object of storage.list()) keys.push(object.key);
	return keys;
}

const mails = () =>
	db
		.select()
		.from(outboundEmail)
		.where(and(eq(outboundEmail.template, 'nda_record'), notInArray(outboundEmail.id, earlierMail)))
		.orderBy(desc(outboundEmail.to));

const purge = (handle: Db, requesterId: string) =>
	purgeRequester(handle, { requesterId, staffUserId, ip: null, storage });

const textOf = async (key: string) =>
	drawnText(new Uint8Array(await new Response(await storage.stream(key)).arrayBuffer()));

/** Runs `during` once, after the object is stored and before its key is saved. */
function afterPut(during: () => Promise<unknown>): StorageAdapter {
	return {
		...storage,
		async put(key, data) {
			const result = await storage.put(key, data);
			await during();
			return result;
		}
	};
}

describe('drawing a record', () => {
	it('says what was accepted, not what is true when it is drawn', async () => {
		const { acceptanceId, requesterId, email, sha256 } = await accepted({ ageSeconds: 7200 });
		await db
			.update(requester)
			.set({ name: 'Renamed', company: 'Renamed Ltd' })
			.where(eq(requester.id, requesterId));

		expect(await drawRecord(db, storage, acceptanceId)).toBe(true);

		const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		const text = await textOf(row!.recordPdfKey!);
		for (const part of [
			'The text.',
			'Łukasz Nowak',
			email,
			'Fixture GmbH',
			'203.0.113.9',
			sha256,
			`${row!.acceptedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`
		]) {
			expect(text).toContain(part);
		}
		expect(text).not.toContain('Renamed');
	});

	it('finds the language by the accepted text', async () => {
		const { acceptanceId, email } = await accepted({ signs: 'de' });

		await drawRecord(db, storage, acceptanceId, 'en');

		expect(await textOf((await keyOf(acceptanceId))!)).toContain('Der Text.');
		expect(await mails()).toMatchObject([
			{ to: STAFF, locale: 'de' },
			{ to: email, locale: 'de', payload: { agreement: 'Geheimhaltung' } }
		]);
	});

	it.each([
		{ asked: 'de', drawn: 'de' },
		{ asked: undefined, drawn: 'en' }
	])(
		'takes the language of the page, or else of the person, where languages share a text',
		async ({ asked, drawn }) => {
			const same = await accepted({ de: 'One text.', en: 'One text.' });
			await db.update(requester).set({ locale: 'en' }).where(eq(requester.id, same.requesterId));

			await drawRecord(db, storage, same.acceptanceId, asked);

			expect((await mails()).find((mail) => mail.to === same.email)!.locale).toBe(drawn);
		}
	);

	it('leaves one record, one object and one set of mails of several drawn at once', async () => {
		const { acceptanceId, email } = await accepted();
		let arrived = 0;
		const { promise: all, resolve: open } = Promise.withResolvers<void>();
		const together = afterPut(async () => {
			if (++arrived === 3) open();
			await all;
		});

		const outcomes = await Promise.all([1, 2, 3].map(() => drawRecord(db, together, acceptanceId)));

		expect(outcomes.filter(Boolean)).toHaveLength(1);
		const key = await keyOf(acceptanceId);
		expect(await stored()).toEqual([key]);
		const queued = await mails();
		expect(queued.map((mail) => mail.to)).toEqual([STAFF, email]);
		for (const mail of queued) {
			expect(mail.payload).toMatchObject({ attachments: [{ storageKey: key }] });
		}
		expect(await drawRecord(db, storage, acceptanceId)).toBe(false);
	});

	it('is repeated after a crash before the key was saved, and the sweep takes what was left', async () => {
		const { acceptanceId } = await accepted();
		await expect(
			drawRecord(failingInsert(db, outboundEmail), storage, acceptanceId)
		).rejects.toThrow();
		expect(await keyOf(acceptanceId)).toBeNull();
		expect(await mails()).toEqual([]);
		const [left] = await stored();

		const sweptMeanwhile = afterPut(async () => {
			await sweepStorage(db, storage).catch(() => {});
		});
		expect(await drawRecord(db, sweptMeanwhile, acceptanceId)).toBe(true);
		const key = (await keyOf(acceptanceId))!;
		expect((await stored()).sort()).toEqual([left, key].sort());

		expect(await sweepStorage(db, storage, { now: new Date(Date.now() + 2 * DAY) })).toBe(1);
		expect(await stored()).toEqual([key]);
	});
});

describe('an erasure', () => {
	const nothingLeft = async (acceptanceId: string) => {
		expect(await keyOf(acceptanceId)).toBeNull();
		expect(await stored()).toEqual([]);
		expect(await mails()).toEqual([]);
	};

	it('before the drawing leaves nothing to draw', async () => {
		const { acceptanceId, requesterId } = await accepted({ ageSeconds: 7200 });
		await purge(db, requesterId);

		expect(await drawRecord(db, storage, acceptanceId)).toBe(false);
		await drawUndrawnRecords(db, storage, 'overdue');

		await nothingLeft(acceptanceId);
		expect(await countOverdueRecords(db)).toBe(0);
		expect(await undrawnAmong(db, [acceptanceId])).toEqual(new Set());
	});

	it('during the drawing wins', async () => {
		const { acceptanceId, requesterId } = await accepted();

		const drawn = await drawRecord(
			db,
			afterPut(() => purge(db, requesterId)),
			acceptanceId
		);

		expect(drawn).toBe(false);
		await nothingLeft(acceptanceId);
	});

	it('that has begun when the key is saved wins', async () => {
		const { acceptanceId, requesterId } = await accepted();
		let drawing: Promise<boolean>;

		await db.transaction(async (tx) => {
			await purge(tx, requesterId);
			const { promise: put, resolve } = Promise.withResolvers<void>();
			drawing = drawRecord(
				db,
				afterPut(async () => resolve()),
				acceptanceId
			);
			await put;
			await new Promise((done) => setTimeout(done, 300));
		});

		expect(await drawing!).toBe(false);
		await nothingLeft(acceptanceId);
	});
});

describe('the jobs', () => {
	it('leave a fresh acceptance to the process that took it, and share the others by age', async () => {
		const fresh = await accepted({ ageSeconds: 30 });
		const recent = await accepted({ ageSeconds: 120 });
		const old = await accepted({ ageSeconds: 7200 });

		await drawUndrawnRecords(db, storage, 'recent');
		expect(await keyOf(fresh.acceptanceId)).toBeNull();
		expect(await keyOf(recent.acceptanceId)).not.toBeNull();
		expect(await keyOf(old.acceptanceId)).toBeNull();

		await drawUndrawnRecords(db, storage, 'overdue');
		expect(await keyOf(fresh.acceptanceId)).toBeNull();
		expect(await keyOf(old.acceptanceId)).not.toBeNull();
	});

	it('draw the others beside records that fail, log one line, and list those for staff', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const broken = [await accepted({ ageSeconds: 9000 }), await accepted({ ageSeconds: 8000 })];
		const sound = await accepted({ ageSeconds: 7200 });
		const brokenIds = broken.map((row) => row.acceptanceId);
		await db
			.update(ndaAcceptance)
			.set({ templateSha256: 'f'.repeat(64) })
			.where(inArray(ndaAcceptance.id, brokenIds));

		await drawUndrawnRecords(db, storage, 'overdue');

		expect(await keyOf(sound.acceptanceId)).not.toBeNull();
		expect(log).toHaveBeenCalledTimes(1);
		const line = JSON.parse(log.mock.calls[0]![0] as string);
		expect(line).toMatchObject({ level: 'error', scope: 'acceptance-records', failed: 2 });
		expect(line.acceptanceIds.sort()).toEqual([...brokenIds].sort());

		expect(await countOverdueRecords(db)).toBe(2);
		expect(await listOverdueRecords(db, 'en')).toMatchObject(
			broken.map(({ acceptanceId, email }) => ({
				id: acceptanceId,
				email,
				agreement: 'Secrecy',
				version: 1
			}))
		);
		expect(await undrawnAmong(db, [...brokenIds, sound.acceptanceId])).toEqual(new Set(brokenIds));
	});
});
