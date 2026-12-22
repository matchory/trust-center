import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	document,
	documentCategory,
	documentTranslation,
	magicLink,
	requester
} from '../../src/lib/server/db/schema';
import {
	cachedOpenRequestCount,
	listRequestsForAdmin,
	openRequestCount,
	openRequestSummary,
	requestableDocuments,
	requestSegmentCounts,
	resetOpenRequestCache,
	statusesForSegment,
	submitRequest
} from '../../src/lib/server/access/requests';
import { hasGatedDocuments } from '../../src/lib/server/content/documents';
import { requestTiers } from '../../src/lib/server/access/scope';
import { REQUEST_SEGMENTS } from '../../src/lib/admin-types';
import type { Db } from '../../src/lib/server/db';

let db: Db;
let close: () => Promise<void>;
let requestTierId: string;
let ndaTierId: string;
let publicTierId: string;
let draftRequestTierId: string;

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `cat-${randomUUID()}` })
		.returning();

	const inserted = await db
		.insert(document)
		.values([
			{
				slug: `req-${randomUUID()}`,
				categoryId: category!.id,
				tier: 'request',
				status: 'published'
			},
			{ slug: `nda-${randomUUID()}`, categoryId: category!.id, tier: 'nda', status: 'published' },
			{
				slug: `pub-${randomUUID()}`,
				categoryId: category!.id,
				tier: 'public',
				status: 'published'
			},
			{ slug: `drf-${randomUUID()}`, categoryId: category!.id, tier: 'request', status: 'draft' }
		])
		.returning();

	requestTierId = inserted[0]!.id;
	ndaTierId = inserted[1]!.id;
	publicTierId = inserted[2]!.id;
	draftRequestTierId = inserted[3]!.id;

	await db
		.insert(documentTranslation)
		.values({ documentId: requestTierId, locale: 'en', title: 'Penetration test report' });
});

afterAll(async () => {
	await close();
});

const submission = {
	name: 'A Person',
	company: 'Acme',
	justification: null,
	locale: 'de',
	linkTtlMinutes: 30
};

describe('requestableDocuments', () => {
	it('offers every published gated document, at either tier', async () => {
		const ids = (await requestableDocuments(db, 'en')).map((row) => row.id);

		expect(ids).toContain(requestTierId);
		// On offer from 3b: an acceptance can be recorded, so a grant naming it is
		// one the system can honour. The form says an agreement is required.
		expect(ids).toContain(ndaTierId);
		// A public document needs no request.
		expect(ids).not.toContain(publicTierId);
		// A draft is not published, so it is not on offer either.
		expect(ids).not.toContain(draftRequestTierId);
	});

	it('falls back to the slug when the locale has no translation', async () => {
		const rows = await requestableDocuments(db, 'de');
		const row = rows.find((r) => r.id === requestTierId);

		expect(row?.title).toBe(row?.slug);
	});

	it('uses the translated title when one exists', async () => {
		const rows = await requestableDocuments(db, 'en');
		const row = rows.find((r) => r.id === requestTierId);

		expect(row?.title).toBe('Penetration test report');
	});

	// The layout's question, asked on every portal page: whether the header and
	// the request page may offer a request at all. Only the true side is
	// testable here, on a database other files also publish into.
	it('answers whether anything is requestable by the same predicate', async () => {
		expect(await hasGatedDocuments(db)).toBe(true);
		expect((await requestableDocuments(db, 'en')).length).toBeGreaterThan(0);
	});
});

describe('submitRequest', () => {
	it('creates an unverified request with no requester and the scope attached', async () => {
		const email = `person-${randomUUID()}@acme.example`;
		const { requestId } = await submitRequest(db, {
			...submission,
			email,
			documentIds: [requestTierId],
			tiers: []
		});

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row?.status).toBe('unverified');
		expect(row?.requesterId).toBeNull();
		expect(row?.submittedEmail).toBe(email.toLowerCase());

		const scope = await db
			.select()
			.from(accessRequestDocument)
			.where(eq(accessRequestDocument.requestId, requestId));
		expect(scope.map((s) => s.documentId)).toEqual([requestTierId]);
	});

	it('issues a magic link bound to the request', async () => {
		const { requestId, magicLinkToken } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [requestTierId],
			tiers: []
		});

		expect(magicLinkToken.length).toBeGreaterThan(20);

		const links = await db.select().from(magicLink).where(eq(magicLink.requestId, requestId));
		expect(links).toHaveLength(1);
		expect(links[0]!.purpose).toBe('verify_request');
		// Hashed at rest: a database disclosure must not hand over a working link.
		expect(links[0]!.tokenHash).not.toBe(magicLinkToken);
	});

	it('refuses a document the requester may not ask for', async () => {
		// The picker filters public documents out; the server must too, or the
		// filter is decoration rather than a control.
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [publicTierId],
				tiers: []
			})
		).rejects.toThrow(/not requestable/i);
	});

	it('refuses an unpublished document', async () => {
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [draftRequestTierId],
				tiers: []
			})
		).rejects.toThrow(/not requestable/i);
	});

	it('leaves nothing behind when it refuses', async () => {
		// The whole submission is one transaction: a rejected scope must not leave
		// an orphaned request or a usable magic link.
		const before = await db.select().from(accessRequest);

		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [publicTierId],
				tiers: []
			})
		).rejects.toThrow();

		expect(await db.select().from(accessRequest)).toHaveLength(before.length);
	});

	it('accepts a tier blanket with no explicit documents, and stores it as a set', async () => {
		const { requestId } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [],
			tiers: ['request']
		});

		expect(await requestTiers(db, requestId)).toEqual(['request']);
	});

	it('accepts a submitted nda tier now that the phase honours it', async () => {
		// Refused until 3b, because nothing could record an acceptance. What
		// bounds it now is not the submission but the approval: a blanket carrying
		// an agreement cannot be auto-approved (§10.1), and delivery re-checks per
		// document (§7.3).
		const { requestId } = await submitRequest(db, {
			...submission,
			email: `person-${randomUUID()}@acme.example`,
			documentIds: [],
			tiers: ['nda']
		});

		expect(await requestTiers(db, requestId)).toEqual(['nda']);
	});

	it('refuses a submission that names nothing at all', async () => {
		await expect(
			submitRequest(db, {
				...submission,
				email: `person-${randomUUID()}@acme.example`,
				documentIds: [],
				tiers: []
			})
		).rejects.toThrow(/empty scope/i);
	});

	it('issues a fresh request for an email that already has one', async () => {
		// Enumeration resistance: a repeat submission behaves exactly like a first
		// one, so nothing observable distinguishes a known email from a new one.
		const email = `person-${randomUUID()}@acme.example`;
		const payload = {
			...submission,
			email,
			documentIds: [requestTierId],
			tiers: []
		};

		const first = await submitRequest(db, payload);
		const second = await submitRequest(db, payload);

		expect(second.requestId).not.toBe(first.requestId);
		expect(second.magicLinkToken).not.toBe(first.magicLinkToken);
	});
});

describe('openRequestCount', () => {
	const seeded: string[] = [];
	let personId: string | undefined;

	beforeAll(async () => {
		// The requester lives here rather than inside a case: `--sequence.shuffle.tests`
		// runs them in any order, and a case that inserted against a fixture another
		// case created would fail for a reason that has nothing to do with counting.
		const [person] = await db
			.insert(requester)
			.values({
				email: `waiting-${randomUUID()}@acme.example`,
				name: 'A Person',
				company: 'Acme',
				companyDomain: 'acme.example',
				locale: 'de'
			})
			.returning({ id: requester.id });
		personId = person!.id;
	});

	afterAll(async () => {
		// Scoped to the rows this block created: the suite shares one database,
		// and a leftover `pending` row is what the next file's count would pick
		// up. Guarded, so a failure inside the test surfaces as itself rather
		// than as a cleanup error over a fixture that was never inserted.
		if (seeded.length > 0) {
			await db.delete(accessRequest).where(inArray(accessRequest.id, seeded));
		}
		if (personId) await db.delete(requester).where(eq(requester.id, personId));
	});

	it('counts the requests waiting on a human, and nothing else', async () => {
		// A delta, not an absolute count. `openRequestCount` asks the whole table
		// — the badge is a deployment-wide number — so another file's leftover
		// `pending` row would decide an assertion written as `toBe(2)`. Measuring
		// across the seed pins down exactly what this has to pin down: which of
		// the four statuses below the count picks up.
		const before = await openRequestCount(db);

		const rows = await db
			.insert(accessRequest)
			.values([
				{ requesterId: personId, status: 'pending' },
				{ requesterId: personId, status: 'info_requested' },
				// Decided, so nobody is waiting on it.
				{ requesterId: personId, status: 'approved', decidedAt: new Date() },
				// Waiting on the requester rather than on staff: nobody has proven
				// they control that address yet, and the sweep job deletes it.
				{
					status: 'unverified',
					submittedEmail: `unverified-${randomUUID()}@acme.example`,
					submittedName: 'A Person',
					submittedCompany: 'Acme'
				}
			])
			.returning({ id: accessRequest.id });
		// Pushed, never assigned: another case in this block seeds a row of its
		// own, and an assignment here would drop it from the cleanup.
		seeded.push(...rows.map((row) => row.id));

		expect((await openRequestCount(db)) - before).toBe(2);
	});

	it('reports the oldest open request, and ignores decided ones', async () => {
		// The tile's sub-line is "age of the oldest" (spec §8.1), so the summary
		// carries the timestamp rather than making the page run a second query
		// against the same index.
		//
		// Its own open row, because the count is deployment-wide: this case used
		// to rely on the sibling above having run first, and under
		// `--sequence.shuffle.tests` it runs first about half the time and finds
		// an empty queue. Found by running the gate, not by reading the file.
		const [own] = await db
			.insert(accessRequest)
			.values({ requesterId: personId!, status: 'pending' })
			.returning({ id: accessRequest.id });
		seeded.push(own!.id);

		const summary = await openRequestSummary(db);

		expect(summary.count).toBeGreaterThanOrEqual(1);
		expect(summary.oldestAt).toBeInstanceOf(Date);
	});

	it('serves the badge from a memo, and forgets it on demand', async () => {
		// The badge's number, not the tile's: one minute of staleness cannot
		// mislead on "is anything waiting", and the layout runs this on every
		// admin page render (spec §8.1, B1 §4.2).
		resetOpenRequestCache();
		const first = await cachedOpenRequestCount(db);

		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId: personId, status: 'pending' })
			.returning({ id: accessRequest.id });
		seeded.push(row!.id);

		// Same window, so the memo answers and the new row is not seen yet.
		expect(await cachedOpenRequestCount(db)).toBe(first);
		// The live count is what the Overview's tile reads, and it sees it at once.
		expect((await openRequestSummary(db)).count).toBe(first + 1);

		resetOpenRequestCache();
		expect(await cachedOpenRequestCount(db)).toBe(first + 1);
	});
});

describe('the queue reads by segment', () => {
	// Rows this block created, so the cleanup can name them: the suite shares one
	// database, and an unscoped delete turns this file's leftovers into another
	// file's failure.
	const mine: string[] = [];
	let personId: string | undefined;

	beforeAll(async () => {
		// In a `beforeAll` rather than in a case, for the reason the block above
		// says: `--sequence.shuffle.tests` runs cases in any order, and a case
		// inserting against a fixture another case created fails for a reason that
		// has nothing to do with segments.
		const [person] = await db
			.insert(requester)
			.values({
				email: `segment-${randomUUID()}@segments.example`,
				name: 'A Person',
				company: 'Segments GmbH',
				companyDomain: 'segments.example',
				locale: 'de'
			})
			.returning({ id: requester.id });
		personId = person!.id;
	});

	afterAll(async () => {
		if (mine.length > 0) await db.delete(accessRequest).where(inArray(accessRequest.id, mine));
		if (personId) await db.delete(requester).where(eq(requester.id, personId));
	});

	async function seed(status: string): Promise<string> {
		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId: personId!, status })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);
		return row!.id;
	}

	it('lists only the statuses a segment names', async () => {
		const open = await seed('info_requested');
		const done = await seed('approved');

		const pending = await listRequestsForAdmin(db, { statuses: statusesForSegment('pending') });
		const ids = pending.map((row) => row.id);

		// `info_requested` waits on the requester but stays in the open set, and
		// gets its own badge in the list — each row says which side the ball is on
		// (spec §8.5.2).
		expect(ids).toContain(open);
		expect(ids).not.toContain(done);

		const decided = await listRequestsForAdmin(db, { statuses: statusesForSegment('decided') });
		expect(decided.map((row) => row.id)).toContain(done);

		// `all` is not "every status": the queue never lists an unverified request,
		// and that predicate is not the segment's to relax.
		expect(statusesForSegment('all')).toBeUndefined();
		expect(await listRequestsForAdmin(db, { statuses: undefined })).not.toHaveLength(0);
	});

	it('caps at the limit, newest first', async () => {
		// Two rows seeded here rather than one, because the assertion below needs
		// two to say anything: under `--sequence.shuffle.tests` the sibling cases
		// whose rows this used to borrow may run after it, and the case then
		// failed on the length rather than on the order it is about. Found on
		// seed 33; seed 10 happened to order the file so that it passed.
		await seed('pending');
		await seed('pending');
		const capped = await listRequestsForAdmin(db, { limit: 2 });

		expect(capped).toHaveLength(2);
		// The order the limit is applied in matters: "the newest few" is what the
		// Overview's table asks for (spec §8.4), so a limit must not hand back an
		// arbitrary window.
		expect(capped[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(capped[1]!.createdAt.getTime());
	});

	it('counts every segment, and the counts agree with the lists', async () => {
		// Seeded here rather than relied on from a sibling case: under
		// `--sequence.shuffle.tests` the case that seeds an `info_requested` row
		// may run *after* this one, and without such a row in the table the
		// pending count and the pending list agree no matter which statuses either
		// of them thinks are open. A mutation moving `info_requested` out of the
		// open set is what found that — it passed.
		await seed('info_requested');
		await seed('pending');
		await seed('denied');

		const counts = await requestSegmentCounts(db);

		// Deltas are unnecessary here and a stronger assertion is available: the
		// integration suite runs one file at a time, so the counts and the lists see
		// the same table. Each pill is checked against *its own* list rather than
		// against the sum of the others — a status classified into neither segment
		// would satisfy `all === pending + decided` and still put a row under a pill
		// that its list does not contain.
		for (const segment of REQUEST_SEGMENTS) {
			const listed = await listRequestsForAdmin(db, { statuses: statusesForSegment(segment) });
			expect(listed, `the ${segment} pill counts what the ${segment} list holds`).toHaveLength(
				counts[segment]
			);
		}
	});

	it('does not count an unverified request', async () => {
		const before = await requestSegmentCounts(db);
		const [row] = await db
			.insert(accessRequest)
			.values({ status: 'unverified', submittedEmail: `u-${randomUUID()}@segments.example` })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);

		expect(await requestSegmentCounts(db)).toEqual(before);
	});
});
