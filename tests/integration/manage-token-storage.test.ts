import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscription } from '../../src/lib/server/db/schema';
import {
	confirmSubscription,
	issueManageToken,
	subscribe,
	subscriptionByManageToken
} from '../../src/lib/server/subscriptions';

/**
 * Reading the database yields no working credential (F-21): the manage link
 * changes topics and unsubscribes without a sign-in, so neither the
 * subscription row nor the token table may hold it as issued.
 */

let db: Db;
let close: () => Promise<void>;
const email = `subscriber-${randomUUID()}@acme.example`;
let subscriptionId: string;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const subscribed = await subscribe(db, {
		email,
		locale: 'en',
		topics: ['advisory'],
		ttlMinutes: 60
	});
	if (subscribed.kind !== 'created') throw new Error(`unexpected outcome ${subscribed.kind}`);
	const confirmed = await confirmSubscription(db, subscribed.confirmToken);
	if (!confirmed) throw new Error('confirmation failed');
	subscriptionId = confirmed.subscriptionId;
});

afterAll(async () => {
	await db.delete(subscription).where(eq(subscription.email, email));
	await close();
});

/** Every row a dump would show for this subscription, as text. */
async function dumped(): Promise<string> {
	const rows = await db.execute(sql`
		SELECT row_to_json(s)::text AS row FROM subscription s WHERE s.id = ${subscriptionId}
		UNION ALL
		SELECT row_to_json(t)::text FROM subscription_manage_token t
		WHERE t.subscription_id = ${subscriptionId}
	`);
	return JSON.stringify(rows);
}

it('stores no manage token as issued, and every issued one keeps working', async () => {
	const first = await issueManageToken(db, subscriptionId);
	const second = await issueManageToken(db, subscriptionId);

	// The control: the tokens handed out are the working credentials.
	expect((await subscriptionByManageToken(db, first!.token))?.id).toBe(subscriptionId);
	expect((await subscriptionByManageToken(db, second!.token))?.id).toBe(subscriptionId);

	const dump = await dumped();
	expect(dump).not.toContain(first!.token);
	expect(dump).not.toContain(second!.token);
});

it('issues no token for a subscription that is not confirmed', async () => {
	const pending = `pending-${randomUUID()}@acme.example`;
	const subscribed = await subscribe(db, {
		email: pending,
		locale: 'en',
		topics: ['advisory'],
		ttlMinutes: 60
	});
	try {
		expect(await issueManageToken(db, subscribed.subscriptionId)).toBeNull();
	} finally {
		await db.delete(subscription).where(eq(subscription.email, pending));
	}
});
