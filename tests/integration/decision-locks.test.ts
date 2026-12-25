import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { decideRequest, DecisionRejected, queueQuestion } from '../../src/lib/server/access/decide';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRequest,
	auditEvent,
	document,
	documentCategory,
	outboundEmail,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { listUndelivered } from '../../src/lib/server/mail/undelivered';
import { purgeRequester } from '../../src/lib/server/purge';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { seedDocument, seedRequest, seedRequester, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;
let documentId: string;
let categoryId: string;
let cleanUpMail: () => Promise<void>;
const people: string[] = [];

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);
	staffUserId = await seedStaff(db);
	documentId = await seedDocument(db, { slug: `locks-${randomUUID()}`, tier: 'request' });
	const [row] = await db
		.select({ categoryId: document.categoryId })
		.from(document)
		.where(eq(document.id, documentId));
	categoryId = row!.categoryId;
});

afterEach(async () => {
	await db.delete(accessGrant).where(inArray(accessGrant.requesterId, people));
	await db.delete(accessRequest).where(inArray(accessRequest.requesterId, people));
	await db.delete(requester).where(inArray(requester.id, people));
	people.length = 0;
});

afterAll(async () => {
	await cleanUpMail();
	await db.delete(document).where(eq(document.id, documentId));
	await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
	await db.delete(staffUser).where(eq(staffUser.id, staffUserId));
	await close();
});

async function pending(): Promise<{ requesterId: string; requestId: string }> {
	const email = `locks-${randomUUID()}@locks.example`;
	const requesterId = await seedRequester(db, { email });
	people.push(requesterId);
	const requestId = await seedRequest(db, { requesterId });
	await queueQuestion(db, {
		requestId,
		to: email,
		locale: 'en',
		question: 'Which entity signs?',
		replyTo: null
	});
	return { requesterId, requestId };
}

/** `beforeCommit` runs with the decision written and its locks held. */
const decide = (
	requestId: string,
	decision: 'approve' | 'deny',
	beforeCommit?: () => Promise<void>
) =>
	db.transaction(async (tx) => {
		const decided = await decideRequest(tx, {
			requestId,
			staff: { id: staffUserId },
			decision,
			documentIds: decision === 'approve' ? [documentId] : [],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: [],
			origin: {}
		});
		await beforeCommit?.();
		return decided;
	});

const erase = (requesterId: string) =>
	purgeRequester(db, { requesterId, staffUserId, ip: null, storage: {} as StorageAdapter });

const grantsOf = (requesterId: string) =>
	db.select().from(accessGrant).where(eq(accessGrant.requesterId, requesterId));

function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => (open = resolve));
	return { open, opened };
}

async function untilBlocked(count: number): Promise<void> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		const [row] = await db.execute<{ waiting: number }>(
			sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
				WHERE wait_event_type = 'Lock' AND datname = current_database()`
		);
		if (row!.waiting >= count) return;
		if (Date.now() > deadline) throw new Error(`never saw ${count} statements waiting for a lock`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

it('a decision withdraws a question that kept failing, and nothing calls that a lost mail', async () => {
	const { requestId } = await pending();
	const question = sql`${outboundEmail.payload}->>'requestId' = ${requestId}`;
	const [mail] = await db
		.update(outboundEmail)
		.set({ attempts: 7, lastError: 'timeout' })
		.where(question)
		.returning({ id: outboundEmail.id });
	expect((await listUndelivered(db)).map((row) => row.id)).toContain(mail!.id);

	await decide(requestId, 'deny');

	expect((await listUndelivered(db)).map((row) => row.id)).not.toContain(mail!.id);
});

describe('two decisions on one request at once', () => {
	it.each([
		['approve', 'approve'],
		['approve', 'deny'],
		['deny', 'approve']
	] as const)('%s wins over a later %s', async (first, second) => {
		const { requesterId, requestId } = await pending();
		const holding = gate();
		const release = gate();

		const winner = decide(requestId, first, async () => {
			holding.open();
			await release.opened;
		});
		await holding.opened;
		const loser = decide(requestId, second);
		loser.catch(() => {});
		await untilBlocked(1);
		release.open();

		await expect(winner).resolves.toMatchObject({
			status: first === 'approve' ? 'approved' : 'denied'
		});
		await expect(loser).rejects.toThrow(DecisionRejected);
		expect(await grantsOf(requesterId)).toHaveLength(first === 'approve' ? 1 : 0);
	});
});

describe('a decision and the erasure of the person who asked', () => {
	it('refuses to decide the request of somebody already erased', async () => {
		const { requesterId, requestId } = await pending();
		await erase(requesterId);

		for (const decision of ['approve', 'deny'] as const) {
			await expect(decide(requestId, decision)).rejects.toThrow(DecisionRejected);
		}
		expect(await grantsOf(requesterId)).toEqual([]);
	});

	it('does not deadlock, and an erasure under way wins', async () => {
		const { requesterId, requestId } = await pending();
		const [event] = await db
			.insert(auditEvent)
			.values({ actorType: 'requester', actorId: requesterId, action: 'requester.signed_in' })
			.returning({ id: auditEvent.id });

		// Holds the erasure between the person's row, which it has, and their mails, which it needs.
		const held = gate();
		const release = gate();
		const blocker = db.transaction(async (tx) => {
			await tx.select().from(auditEvent).where(eq(auditEvent.id, event!.id)).for('update');
			held.open();
			await release.opened;
		});
		await held.opened;
		const erasure = erase(requesterId);
		await untilBlocked(1);
		const decision = decide(requestId, 'approve');
		decision.catch(() => {});
		await untilBlocked(2);
		release.open();

		const [erased, decided] = await Promise.allSettled([erasure, decision, blocker]);
		expect(erased).toMatchObject({ status: 'fulfilled' });
		expect(decided).toMatchObject({
			status: 'rejected',
			reason: expect.any(DecisionRejected)
		});
		expect(await grantsOf(requesterId)).toEqual([]);
	});

	it('lets a decision under way finish, then erases', async () => {
		const { requesterId, requestId } = await pending();
		const holding = gate();
		const release = gate();
		const decision = decide(requestId, 'approve', async () => {
			holding.open();
			await release.opened;
		});
		await holding.opened;
		const erasure = erase(requesterId);
		await untilBlocked(1);
		release.open();

		await expect(decision).resolves.toMatchObject({ status: 'approved' });
		await expect(erasure).resolves.toBeDefined();
		const [person] = await db.select().from(requester).where(eq(requester.id, requesterId));
		expect(person!.purgedAt).not.toBeNull();
	});
});
