import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRequestForAdmin } from '../../src/lib/server/access/requests';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	magicLink,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { issueMagicLink } from '../../src/lib/server/identity/magic-link';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { purgeRequester } from '../../src/lib/server/purge';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { seedStaff } from '../setup/fixtures';

/**
 * After an erasure nothing in the product shows the person's data, and nothing
 * starts recording them again: what the purge leaves behind is what an admin
 * still reads, and the audit log cannot be erased a second time.
 */

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;
const requesterIds: string[] = [];

/** These cases own no stored objects; the purge needs an adapter regardless. */
const noStorage = createLocalStorage('./data/storage');

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	staffUserId = await seedStaff(db);
});

afterAll(async () => {
	if (requesterIds.length > 0) {
		await db.delete(accessRequest).where(inArray(accessRequest.requesterId, requesterIds));
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	}
	await db.delete(staffUser).where(eq(staffUser.id, staffUserId));
	await close();
});

async function person(): Promise<string> {
	const row = await upsertRequester(db, {
		email: `erased-${randomUUID()}@acme.example`,
		name: 'An Erased Person',
		company: 'Acme',
		locale: 'en'
	});
	requesterIds.push(row.id);
	return row.id;
}

describe('erasing a requester', () => {
	it('spends their unused sign-in links, so one issued before the erasure records nothing after it', async () => {
		const id = await person();
		const { token } = await issueMagicLink(db, {
			purpose: 'sign_in',
			ttlMinutes: 60,
			requesterId: id
		});

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });
		// Spent by the purge itself, not only refused when presented.
		expect.soft(await db.select().from(magicLink).where(eq(magicLink.requesterId, id))).toEqual([]);

		const signedIn = await consumeSignInLink(db, {
			token,
			ip: '203.0.113.7',
			ua: 'Mail client link follower'
		});

		// The purge nulled actor_id on every earlier event, so any row naming the
		// person now was written after the erasure — with an address and a
		// browser no second purge can clear.
		expect.soft(await db.select().from(auditEvent).where(eq(auditEvent.actorId, id))).toEqual([]);
		expect(signedIn).toBeNull();
	});

	// The purge spends the links it finds; this is one it could not have
	// found, issued in a race with it, and the sign-in is what refuses it.
	it('refuses a sign-in link that names an erased person, writing nothing', async () => {
		const id = await person();
		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });
		const { token } = await issueMagicLink(db, {
			purpose: 'sign_in',
			ttlMinutes: 60,
			requesterId: id
		});

		expect(await consumeSignInLink(db, { token, ip: '203.0.113.8', ua: 'Raced link' })).toBeNull();
		expect(await db.select().from(auditEvent).where(eq(auditEvent.actorId, id))).toEqual([]);
	});

	it('blanks the free text they wrote on their requests', async () => {
		const id = await person();
		const marker = `call me on +49 170 ${randomUUID().slice(0, 8)}`;
		const [request] = await db
			.insert(accessRequest)
			.values({ requesterId: id, status: 'approved', justification: `Vendor review, ${marker}` })
			.returning({ id: accessRequest.id });

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

		const [after] = await db
			.select({ justification: accessRequest.justification })
			.from(accessRequest)
			.where(eq(accessRequest.id, request!.id));
		expect(after?.justification ?? null).toBeNull();
		// What the request page reads to say the purpose was erased, not absent.
		expect((await getRequestForAdmin(db, request!.id))?.requesterPurged).toBe(true);
	});
});
