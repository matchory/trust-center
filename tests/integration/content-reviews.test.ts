import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { seedDocument, SeededRows } from '../setup/fixtures';
import { caught, inConsole, opsModules, trackPeople, type Actor } from '../helpers/ops';

const NOW = new Date('2026-06-01T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

const people = trackPeople();
const seeded = new SeededRows();
const KINDS = ['certification', 'document', 'control', 'subprocessor'] as const;
type Kind = (typeof KINDS)[number];
const made: Record<Kind | 'controlGroup', string[]> = {
	certification: [],
	document: [],
	control: [],
	subprocessor: [],
	controlGroup: []
};

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'en',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'content-reviews-'))
	});
});

async function drop() {
	const { db, schema } = await opsModules();
	await db.delete(schema.reviewReminder);
	const tables = [
		['certification', schema.certification],
		['control', schema.control],
		['subprocessor', schema.subprocessor],
		['controlGroup', schema.controlGroup]
	] as const;
	for (const [kind, table] of tables) {
		if (made[kind].length > 0) await db.delete(table).where(inArray(table.id, made[kind]));
	}
	await seeded.cleanUp(db);
	for (const list of [...Object.values(made), seeded.documents, seeded.categories]) {
		list.length = 0;
	}
}

afterEach(drop);
afterAll(async () => {
	const { db, schema } = await opsModules();
	await db.delete(schema.outboundEmail).where(eq(schema.outboundEmail.template, TEMPLATE));
	await people.release();
});

const TEMPLATE = 'staff_content_attention';

interface Values {
	ownerStaffId?: string | null;
	reviewIntervalDays?: number | null;
	reviewedAt?: Date | null;
	createdAt?: Date;
	published?: boolean;
	endedAt?: Date | null;
}

async function make(kind: Kind, { published = true, endedAt, ...review }: Values = {}) {
	const { db, schema } = await opsModules();
	const slug = `rev-${randomUUID()}`;
	let id: string;
	if (kind === 'document') {
		id = await seedDocument(db, {
			slug,
			tier: 'public',
			status: published ? 'published' : 'draft',
			file: false
		});
		const [row] = await db
			.update(schema.document)
			.set(review)
			.where(eq(schema.document.id, id))
			.returning({ categoryId: schema.document.categoryId });
		seeded.documents.push(id);
		seeded.categories.push(row!.categoryId);
		await db
			.insert(schema.documentTranslation)
			.values({ documentId: id, locale: 'en', title: 'Named' });
	} else if (kind === 'control') {
		const [group] = await db.insert(schema.controlGroup).values({ slug }).returning();
		made.controlGroup.push(group!.id);
		const [row] = await db
			.insert(schema.control)
			.values({ slug, groupId: group!.id, status: 'implemented', published, ...review })
			.returning();
		id = row!.id;
		await db
			.insert(schema.controlTranslation)
			.values({ controlId: id, locale: 'en', title: 'Named' });
	} else if (kind === 'certification') {
		const [row] = await db
			.insert(schema.certification)
			.values({ slug, framework: 'Named', published, ...review })
			.returning();
		id = row!.id;
	} else {
		const [row] = await db
			.insert(schema.subprocessor)
			.values({
				slug,
				name: 'Named',
				legalEntity: 'Named GmbH',
				country: 'DE',
				region: 'EU',
				published,
				endedAt,
				...review
			})
			.returning();
		id = row!.id;
	}
	made[kind].push(id);
	return id;
}

async function dueNow(now = NOW) {
	const { db } = await opsModules();
	const { listDueReviews } = await import('../../src/lib/server/content/reviews');
	const mine = new Set(Object.values(made).flat());
	return (await listDueReviews(db, { defaultLocale: 'en', now })).filter((item) =>
		mine.has(item.subjectId)
	);
}

async function remind(now = NOW) {
	const { db } = await opsModules();
	const { sendContentReminders } = await import('../../src/lib/server/content/reminders');
	return sendContentReminders(db, {
		locales: ['de', 'en'],
		defaultLocale: 'en',
		baseUrl: 'https://trust.example.com',
		now
	});
}

async function owner() {
	const { db, schema } = await opsModules();
	const id = await people.person();
	const [row] = await db
		.update(schema.staffUser)
		.set({ role: 'approver' })
		.where(eq(schema.staffUser.id, id))
		.returning({ email: schema.staffUser.email });
	const mails = () =>
		db.select().from(schema.outboundEmail).where(eq(schema.outboundEmail.to, row!.email));
	return { id, mails };
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await opsModules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)))
		.orderBy(schema.auditEvent.seq);
}

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await opsModules();
	return (await runOperation(getOperation(name)!, actor, input, { locale: 'en' })) as Record<
		string,
		unknown
	> & { updatedAt: string };
}

describe('the list of due reviews', () => {
	it.each(KINDS)('holds a published %s from 80 percent of its interval on', async (kind) => {
		const id = await make(kind, { reviewIntervalDays: 100, reviewedAt: at(0) });

		expect(await dueNow(at(80))).toEqual([]);
		expect(await dueNow(at(81))).toMatchObject([
			{ subjectId: id, subjectType: kind, freshness: 'due', dueAt: at(100), names: { en: 'Named' } }
		]);
		expect(await dueNow(at(101))).toMatchObject([{ subjectId: id, freshness: 'stale' }]);
	});

	it('leaves out drafts, ended subprocessors and what has no interval', async () => {
		const old = { reviewIntervalDays: 10, reviewedAt: at(-100) };
		await make('certification', { ...old, published: false });
		await make('document', { ...old, published: false });
		await make('subprocessor', { ...old, endedAt: at(-1) });
		await make('control', { reviewIntervalDays: null, reviewedAt: null });
		const ending = await make('subprocessor', { ...old, endedAt: at(1) });

		expect((await dueNow()).map((item) => item.subjectId)).toEqual([ending]);
	});

	it('holds what has an interval and was never reviewed, the longest due first', async () => {
		const never = await make('control', { reviewIntervalDays: 365, createdAt: at(-5) });
		const overdue = await make('document', { reviewIntervalDays: 10, reviewedAt: at(-100) });

		expect(await dueNow()).toMatchObject([
			{ subjectId: overdue, freshness: 'stale' },
			{ subjectId: never, freshness: 'never_reviewed', dueAt: at(-5) }
		]);
	});
});

describe('reminders of a review', () => {
	it.each(KINDS)('go to the owner of a %s when due and when overdue, once each', async (kind) => {
		const person = await owner();
		const id = await make(kind, {
			ownerStaffId: person.id,
			reviewIntervalDays: 100,
			reviewedAt: at(0)
		});

		for (const [day, mails] of [
			[79, 0],
			[81, 1],
			[99, 1],
			[101, 2],
			[300, 2]
		] as const) {
			await remind(at(day));
			expect(await person.mails(), `day ${day}`).toHaveLength(mails);
		}
		const sent = await events(`${kind}.review_due`, id);
		expect(sent.map((row) => row.meta)).toMatchObject([
			{ name: 'Named', dueOn: '2026-09-09', overdue: false },
			{ name: 'Named', dueOn: '2026-09-09', overdue: true }
		]);

		const { db } = await opsModules();
		const { enrichEvent } = await import('../../src/lib/server/egress/enrich');
		expect(
			await enrichEvent(db, sent[1]!, { baseUrl: 'https://trust.example.com', locale: 'en' })
		).toMatchObject({
			model: {
				summary: 'The review of Named has been overdue since 2026-09-09',
				link: `https://trust.example.com/en/admin/${kind}s/${id}`
			}
		});
	});

	it('are sent once for a review found late, and again for the next one', async () => {
		const { db, schema } = await opsModules();
		const person = await owner();
		const id = await make('control', {
			ownerStaffId: person.id,
			reviewIntervalDays: 10,
			reviewedAt: at(-100)
		});
		await Promise.all([remind(), remind()]);
		await remind(at(1));
		expect(await person.mails()).toHaveLength(1);

		await db
			.update(schema.control)
			.set({ reviewedAt: at(1) })
			.where(eq(schema.control.id, id));
		await remind(at(2));
		expect(await person.mails()).toHaveLength(1);
		expect(
			await db.select().from(schema.reviewReminder).where(eq(schema.reviewReminder.subjectId, id))
		).toEqual([]);

		await remind(at(10));
		expect(await person.mails()).toHaveLength(2);
	});

	it.each(KINDS)(
		'are not repeated for a %s hidden or without an interval for a while',
		async (kind) => {
			const { db, schema } = await opsModules();
			const person = await owner();
			// Microseconds, as `now()` writes them.
			const createdAt = sql`${at(-5).toISOString()}::timestamptz + interval '123 microseconds'`;
			const reviews = { reviewed: { reviewedAt: at(-90) }, never: { createdAt } };
			const table = schema[kind];
			const hidden = kind === 'document' ? { status: 'draft' } : { published: false };
			const shown = kind === 'document' ? { status: 'published' } : { published: true };

			for (const [name, review] of Object.entries(reviews)) {
				const id = await make(kind, { ownerStaffId: person.id, reviewIntervalDays: 100 });
				const set = (values: object) => db.update(table).set(values).where(eq(table.id, id));
				await set(review);
				await remind();
				expect(await events(`${kind}.review_due`, id), name).toHaveLength(1);

				for (const [off, on] of [
					[hidden, shown],
					[{ reviewIntervalDays: null }, { reviewIntervalDays: 100 }]
				] as const) {
					await set(off);
					await remind();
					await set(on);
					await remind();
					expect(await events(`${kind}.review_due`, id), name).toHaveLength(1);
				}
			}
			expect(await person.mails()).toHaveLength(2);
		}
	);

	it('share one mail with what expires', async () => {
		const { db, schema } = await opsModules();
		const person = await owner();
		const id = await make('certification', {
			ownerStaffId: person.id,
			reviewIntervalDays: 10,
			createdAt: at(-1)
		});
		await db
			.update(schema.certification)
			.set({ validUntil: at(5) })
			.where(eq(schema.certification.id, id));

		await remind();

		const mails = await person.mails();
		expect(mails).toHaveLength(1);
		const url = `https://trust.example.com/en/admin/certifications/${id}`;
		expect(mails[0]).toMatchObject({
			template: TEMPLATE,
			payload: {
				items: [
					{ title: 'Named', kind: 'expiring', date: '2026-06-06', url },
					{ title: 'Named', kind: 'never_reviewed', url }
				]
			}
		});
		await db.delete(schema.expiryReminder).where(eq(schema.expiryReminder.subjectId, id));
	});
});

describe('marking reviewed', () => {
	it.each(KINDS)('records who reviewed a %s and leaves the content date', async (kind) => {
		const { db, schema } = await opsModules();
		const person = await people.person();
		const id = await make(kind, { reviewIntervalDays: 10, reviewedAt: at(-100) });
		const table = schema[kind];
		const [before] = await db.select().from(table).where(eq(table.id, id));

		const shape = await run(`${kind}s.mark_reviewed`, inConsole(person), {
			id,
			expectedUpdatedAt: before!.updatedAt.toISOString()
		});

		const [after] = await db.select().from(table).where(eq(table.id, id));
		expect(after!.reviewedByStaffId).toBe(person);
		expect(shape.reviewedAt).toBe(after!.reviewedAt!.toISOString());
		expect(after!.reviewedAt!.getTime()).toBeGreaterThan(at(-100).getTime());
		expect(after!.contentChangedAt).toEqual(before!.contentChangedAt);
		expect(await dueNow(new Date())).toEqual([]);
		expect(await events(`${kind}.reviewed`, id)).toMatchObject([
			{ actorId: person, meta: { name: 'Named' } }
		]);
	});

	it.each(KINDS)('of a %s waits for the person when an agent asks', async (kind) => {
		const { db, schema } = await opsModules();
		const person = await people.person();
		const agent = await people.agentOf(person);
		const id = await make(kind, { reviewIntervalDays: 10 });
		const table = schema[kind];
		const [before] = await db.select().from(table).where(eq(table.id, id));

		const refusal = await caught(
			run(`${kind}s.mark_reviewed`, agent, {
				id,
				expectedUpdatedAt: before!.updatedAt.toISOString()
			})
		);

		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, (refusal as { pendingActionId: string }).pendingActionId));
		const named = kind === 'document' ? `“Named” [${before!.slug}]` : '“Named”';
		expect(waiting!.description).toBe(`Mark the ${kind} ${named} as reviewed`);
		const [after] = await db.select().from(table).where(eq(table.id, id));
		expect(after!.reviewedAt).toBeNull();
	});
});
