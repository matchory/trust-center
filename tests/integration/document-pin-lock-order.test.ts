import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { BY, seedStaff } from '../setup/fixtures';
import { queuedMailCleanup } from '../helpers/db';

/**
 * A third connection holds one document's row, so the first write stops at it and the second starts
 * while the first waits.
 */

let one: Db;
let closeOne: () => Promise<void>;
let two: Db;
let closeTwo: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let three: Db;
let closeThree: () => Promise<void>;
let staffId: string;
let cleanUpMail: () => Promise<void>;
const APPLICATION = `pin-lock-${crypto.randomUUID().slice(0, 8)}`;
const categories: string[] = [];
const statements: string[] = [];
const requests: string[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'pin-lock-'))
	});
	// Tagged, so `waiting` counts this file's backends only.
	const url = new URL(process.env.TEST_DATABASE_URL!);
	url.searchParams.set('application_name', APPLICATION);
	({ db: one, close: closeOne } = createDb(url.href));
	({ db: two, close: closeTwo } = createDb(url.href));
	({ db: three, close: closeThree } = createDb(url.href));
	({ db: holder, close: closeHolder } = createDb(url.href));
	staffId = await seedStaff(one, 'admin');
	cleanUpMail = await queuedMailCleanup(one);
});

afterAll(async () => {
	await cleanUpMail();
	const { accessRequest, document, documentCategory, postureStatement, staffUser } =
		await import('../../src/lib/server/db/schema');
	if (requests.length > 0) {
		await one.delete(accessRequest).where(inArray(accessRequest.id, requests));
	}
	if (categories.length > 0) {
		await one
			.update(document)
			.set({ pinPosition: null })
			.where(inArray(document.categoryId, categories));
	}
	if (statements.length > 0) {
		await one.delete(postureStatement).where(inArray(postureStatement.id, statements));
	}
	if (categories.length > 0) {
		await one.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}
	await one.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await closeHolder();
	await closeThree();
	await closeTwo();
	await closeOne();
});

async function ops() {
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const actor = { kind: 'staff' as const, staffId, via: { kind: 'console' as const } };
	return (db: Db, name: string, input: unknown) =>
		runOperation(getOperation(name)!, actor, input, { db, locale: 'en' });
}

async function threeDocuments() {
	const { createCategory, createDocument } = await import('../../src/lib/server/content/documents');
	const categoryId = await createCategory(one, {
		slug: `lock-${crypto.randomUUID()}`,
		position: 0
	});
	categories.push(categoryId);
	const ids: string[] = [];
	for (let n = 0; n < 3; n++) {
		ids.push(await createDocument(one, { slug: `lock-${crypto.randomUUID()}`, categoryId }));
	}
	return { categoryId, ids };
}

async function waiting(): Promise<number> {
	const rows = await one.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock' AND application_name = ${APPLICATION}`);
	return Number(rows[0]?.n ?? 0);
}

async function until(count: number) {
	const deadline = Date.now() + 5_000;
	while ((await waiting()) < count) {
		if (Date.now() > deadline) throw new Error(`fewer than ${count} writes ever waited`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

const noop = () => {};

/** Starts each write once those before it wait, then releases `held`'s row. */
async function interleaved(
	held: string,
	...writes: (() => Promise<unknown>)[]
): Promise<PromiseSettledResult<unknown>[]> {
	const { document } = await import('../../src/lib/server/db/schema');
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const isLocked = new Promise<void>((resolve) => (locked = resolve));
	const hold = holder.transaction(async (tx) => {
		await tx.select({ id: document.id }).from(document).where(eq(document.id, held)).for('update');
		locked();
		await released;
	});
	await isLocked;
	const started: Promise<unknown>[] = [];
	try {
		for (const [index, write] of writes.entries()) {
			const running = write();
			started.push(running);
			// A write the lock order lets through finishes instead of waiting.
			await Promise.race([until(index + 1), running.then(noop, noop)]);
		}
	} finally {
		release();
		await hold;
	}
	return Promise.allSettled(started);
}

function deadlocked(reason: unknown): boolean {
	for (let error = reason as { code?: string; cause?: unknown } | undefined; error;) {
		if (error.code === '40P01') return true;
		error = error.cause as typeof error;
	}
	return false;
}

function expectNoDeadlock(results: PromiseSettledResult<unknown>[]) {
	for (const result of results) {
		if (result.status === 'rejected') {
			expect(deadlocked(result.reason), String(result.reason)).toBe(false);
			expect(result.reason).toMatchObject({ name: 'OpError' });
		}
	}
}

it('a reorder of a category and a pin at once never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const { categoryId, ids } = await threeDocuments();
		const results = await interleaved(
			ids[1]!,
			() => run(one, 'documents.reorder', { categoryId, ids: [...ids].reverse() }),
			() => run(two, 'documents.pin', { pinned: [ids[2]!, ids[0]!] })
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
	}
});

it('a document delete and a pin at once never deadlock', async () => {
	const run = await ops();
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	const { createPosture } = await import('../../src/lib/server/content/posture');
	for (let round = 0; round < 5; round++) {
		const { ids } = await threeDocuments();
		// The pin locks in id order: the doomed one first, so it is held when the delete asks.
		const [doomed, other, held] = [...ids].sort() as [string, string, string];
		for (let n = 0; n < 2; n++) {
			const statement = await createPosture(one, { slug: `lock-${crypto.randomUUID()}` });
			statements.push(statement);
			await one
				.update(postureStatement)
				.set({ linkKind: 'document', linkDocumentId: doomed })
				.where(eq(postureStatement.id, statement));
		}
		const results = await interleaved(
			held,
			() => run(one, 'documents.pin', { pinned: [other, held] }),
			() => run(two, 'documents.delete', { id: doomed })
		);
		expectNoDeadlock(results);
	}
});

// `held` sorts between the two: the pin holds the reorder's document when the reorder asks, and
// reaches the moved one only after the move has asked for the category.
it('a document moved into a category, a reorder of it and a pin at once never deadlock', async () => {
	const run = await ops();
	const { createCategory, createDocument, getDocumentForAdmin } =
		await import('../../src/lib/server/content/documents');
	const { document } = await import('../../src/lib/server/db/schema');
	for (let round = 0; round < 5; round++) {
		const from = await createCategory(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 });
		const into = await createCategory(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 });
		categories.push(from, into);
		const ids: string[] = [];
		for (let n = 0; n < 3; n++) {
			ids.push(
				await createDocument(one, { slug: `lock-${crypto.randomUUID()}`, categoryId: from })
			);
		}
		const [member, held, moved] = [...ids].sort() as [string, string, string];
		await one.update(document).set({ categoryId: into }).where(eq(document.id, member));
		const doc = (await getDocumentForAdmin(one, moved))!;
		const results = await interleaved(
			held,
			() => run(one, 'documents.pin', { pinned: [member, moved] }),
			() => run(two, 'documents.reorder', { categoryId: into, ids: [member] }),
			() =>
				run(three, 'documents.update', {
					id: moved,
					expectedUpdatedAt: doc.updatedAt.toISOString(),
					slug: doc.slug,
					categoryId: into,
					tier: doc.tier,
					groupIds: []
				})
		);
		expectNoDeadlock(results);
	}
});

it('a reorder and an access request naming two of its documents at once never deadlock', async () => {
	const run = await ops();
	const { updateDocument } = await import('../../src/lib/server/content/documents');
	const { submitRequest } = await import('../../src/lib/server/access/submit');
	const { categoryId, ids } = await threeDocuments();
	for (const id of ids) await updateDocument(one, id, { status: 'published', tier: 'request' });
	const [low, held, high] = [...ids].sort() as [string, string, string];
	const results = await interleaved(
		held,
		() => run(one, 'documents.reorder', { categoryId, ids: [...ids].reverse() }),
		async () => {
			const { requestId } = await submitRequest(two, {
				origin: {},
				email: 'lock@acme.example',
				name: 'Lock',
				company: 'Acme',
				justification: null,
				locale: 'en',
				tiers: [],
				documentIds: [high, low]
			});
			requests.push(requestId);
		}
	);
	expectNoDeadlock(results);
	expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
});

it('saving a group and an access request naming two of its documents at once never deadlock', async () => {
	const { changeGroupMembers, createGroup, deleteGroup } =
		await import('../../src/lib/server/access/groups');
	const { updateDocument } = await import('../../src/lib/server/content/documents');
	const { submitRequest } = await import('../../src/lib/server/access/submit');
	const { ids } = await threeDocuments();
	const groupId = await createGroup(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 }, BY);
	for (const id of ids) await updateDocument(one, id, { status: 'published', tier: 'request' });
	const [low, held, high] = [...ids].sort() as [string, string, string];
	const results = await interleaved(
		held,
		() => one.transaction((tx) => changeGroupMembers(tx, groupId, ids, [])),
		async () => {
			const { requestId } = await submitRequest(two, {
				origin: {},
				email: 'lock-group@acme.example',
				name: 'Lock',
				company: 'Acme',
				justification: null,
				locale: 'en',
				tiers: [],
				documentIds: [high, low]
			});
			requests.push(requestId);
		}
	);
	await deleteGroup(one, groupId, BY);
	expectNoDeadlock(results);
	expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
});

it('a document saved with the groups it has does not hold up the delete of one', async () => {
	const { createGroup, deleteGroup, setDocumentGroups } =
		await import('../../src/lib/server/access/groups');
	const { ids } = await threeDocuments();
	const groups = await Promise.all(
		[0, 1].map(() => createGroup(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 }, BY))
	);
	await setDocumentGroups(one, ids[0]!, groups);

	let saved!: () => void;
	const isSaved = new Promise<void>((resolve) => (saved = resolve));
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	const saving = one.transaction(async (tx) => {
		await setDocumentGroups(tx, ids[0]!, groups);
		saved();
		await released;
	});
	await isSaved;
	try {
		await two.transaction(async (tx) => {
			await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
			expect(await deleteGroup(tx, groups[0]!, BY)).toBe(true);
		});
	} finally {
		release();
		await saving;
	}
	await deleteGroup(one, groups[1]!, BY);
});

it('deleting a group moves the version of a document that joined it meanwhile', async () => {
	const { createGroup, deleteGroup, setDocumentGroups } =
		await import('../../src/lib/server/access/groups');
	const { document } = await import('../../src/lib/server/db/schema');
	const { ids } = await threeDocuments();
	const groupId = await createGroup(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 }, BY);
	const version = async () => {
		const [row] = await one
			.select({ updatedAt: document.updatedAt })
			.from(document)
			.where(eq(document.id, ids[0]!));
		return row!.updatedAt.getTime();
	};
	const before = await version();

	let deleting: Promise<boolean> | undefined;
	await one.transaction(async (tx) => {
		await setDocumentGroups(tx, ids[0]!, [groupId]);
		deleting = deleteGroup(two, groupId, BY);
		await expect
			.poll(async () => {
				const [row] = await one.execute<{ n: string }>(sql`
					SELECT count(*)::text AS n FROM pg_stat_activity
					WHERE wait_event_type = 'Lock' AND datname = current_database()`);
				return Number(row!.n);
			})
			.toBeGreaterThan(0);
	});
	expect(await deleting).toBe(true);
	expect(await version()).toBeGreaterThan(before);
});

it('deleting a group that a document has just joined never deadlocks with a write of its documents', async () => {
	const { createGroup, deleteGroup, setDocumentGroups } =
		await import('../../src/lib/server/access/groups');
	const { document } = await import('../../src/lib/server/db/schema');
	const { ids } = await threeDocuments();
	const [joins, , member] = [...ids].sort() as [string, string, string];
	const groupId = await createGroup(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 }, BY);
	await setDocumentGroups(one, member, [groupId]);
	const lock = (db: Db, id: string) =>
		db.select({ id: document.id }).from(document).where(eq(document.id, id)).for('no key update');

	let deleting: Promise<boolean> | undefined;
	let writing: Promise<unknown> | undefined;
	await holder.transaction(async (tx) => {
		await setDocumentGroups(tx, joins, [groupId]);
		deleting = deleteGroup(one, groupId, BY);
		deleting.catch(noop);
		await until(1);
		writing = two.transaction(async (other) => {
			await lock(other, joins);
			await lock(other, member);
		});
		writing.catch(noop);
		await until(2);
	});
	const results = await Promise.allSettled([deleting!, writing!]);
	expectNoDeadlock(results);
	expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
});

it.each(['the document first', 'the group first'])(
	"a document's confirmed save and its group's never deadlock, %s",
	async (first) => {
		const run = await ops();
		const { createGroup, getGroup } = await import('../../src/lib/server/access/groups');
		const { getDocumentForAdmin } = await import('../../src/lib/server/content/documents');
		const { ids } = await threeDocuments();
		const id = ids[0]!;
		const groupId = await createGroup(one, { slug: `lock-${crypto.randomUUID()}` }, BY);
		const updatedAt = (await getGroup(one, groupId))!.updatedAt.toISOString();
		const row = (await getDocumentForAdmin(one, id))!;
		const document = () =>
			run(one, 'documents.update', {
				id,
				expectedUpdatedAt: row.updatedAt.toISOString(),
				slug: row.slug,
				categoryId: row.categoryId,
				tier: row.tier,
				groupIds: [groupId],
				ownerStaffId: null,
				reviewIntervalDays: null,
				expectedGroups: [{ id: groupId, updatedAt }]
			});
		const group = () =>
			run(two, 'access_groups.change_documents', {
				id: groupId,
				expectedUpdatedAt: updatedAt,
				add: [id],
				remove: []
			});
		const results = await interleaved(
			id,
			...(first === 'the document first' ? [document, group] : [group, document])
		);
		expectNoDeadlock(results);
		expect(results.map((result) => result.status)).toContain('fulfilled');
	}
);
