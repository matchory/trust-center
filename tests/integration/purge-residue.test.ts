import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRequestForAdmin } from '../../src/lib/server/access/queue';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	magicLink,
	requester,
	staffUser,
	subscription
} from '../../src/lib/server/db/schema';
import { issueMagicLink } from '../../src/lib/server/identity/magic-link';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { purgeRequester } from '../../src/lib/server/purge';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;
const requesterIds: string[] = [];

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
		expect.soft(await db.select().from(magicLink).where(eq(magicLink.requesterId, id))).toEqual([]);

		const signedIn = await consumeSignInLink(db, {
			token,
			ip: '203.0.113.7',
			ua: 'Mail client link follower'
		});

		// The purge nulled actor_id on earlier events, so any row naming them is from after it.
		expect.soft(await db.select().from(auditEvent).where(eq(auditEvent.actorId, id))).toEqual([]);
		expect(signedIn).toBeNull();
	});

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

	it('ends the subscription under their address and clears its events', async () => {
		const id = await person();
		const [{ email }] = (await db
			.select({ email: requester.email })
			.from(requester)
			.where(eq(requester.id, id))) as [{ email: string }];
		const [mine, other] = await db
			.insert(subscription)
			.values(
				[email, `other-${email}`].map((address) => ({
					email: address,
					locale: 'en',
					confirmedAt: new Date(),
					lastNotifiedAt: new Date()
				}))
			)
			.returning({ id: subscription.id });
		for (const { id: subscriptionId } of [mine!, other!]) {
			await recordEvent(db, {
				actor: { type: 'subscriber', id: subscriptionId },
				action: 'subscription.confirmed',
				subjectType: 'subscription',
				subjectId: subscriptionId,
				ip: '203.0.113.9',
				ua: 'Subscriber Browser'
			});
		}

		const { eventsPseudonymized } = await purgeRequester(db, {
			requesterId: id,
			staffUserId,
			ip: null,
			storage: noStorage
		});

		expect(eventsPseudonymized).toBe(1);
		const left = await db
			.select({ id: subscription.id })
			.from(subscription)
			.where(inArray(subscription.id, [mine!.id, other!.id]));
		expect(left).toEqual([{ id: other!.id }]);
		const traceOf = (subjectId: string) =>
			db
				.select({ ip: auditEvent.ip, ua: auditEvent.ua })
				.from(auditEvent)
				.where(eq(auditEvent.subjectId, subjectId));
		expect(await traceOf(mine!.id)).toEqual([{ ip: null, ua: null }]);
		expect(await traceOf(other!.id)).toEqual([{ ip: '203.0.113.9', ua: 'Subscriber Browser' }]);
		await db.delete(subscription).where(eq(subscription.id, other!.id));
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
		expect((await getRequestForAdmin(db, request!.id))?.requesterPurged).toBe(true);
	});
});
