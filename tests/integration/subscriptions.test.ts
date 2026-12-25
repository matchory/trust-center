import { randomUUID } from 'node:crypto';
import { isRedirect } from '@sveltejs/kit';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscription, subscriptionTopic } from '../../src/lib/server/db/schema';
import type { UpdateKind } from '../../src/lib/content-types';
import { queryEvents } from '../../src/lib/server/audit';
import {
	confirmSubscription,
	issueManageToken,
	saveSubscription,
	subscribe,
	subscriptionByManageToken,
	sweepUnconfirmedSubscriptions,
	unsubscribe
} from '../../src/lib/server/subscriptions';
import { actions as subscribeActions } from '../../src/routes/(portal)/subscribe/+page.server';
import { actions as confirmActions } from '../../src/routes/(portal)/subscribe/confirm/+page.server';
import { actions as manageActions } from '../../src/routes/(portal)/subscribe/manage/+page.server';
import { lastMailUrl, rejectionCause } from '../helpers/db';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;

// Unmocked, the actions' `getDb()` would open a second pool that nothing closes.
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => db }));

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

	// `getConfig()` memoises, so this must be set before any action runs.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.test',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.test',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

afterAll(async () => {
	await cleanUpMail();
	await close();
});

describe('subscription check constraints', () => {
	it('accepts a well-formed unconfirmed row', async () => {
		const [row] = await db
			.insert(subscription)
			.values({
				email: `unconfirmed-${Date.now()}@example.test`,
				locale: 'de',
				confirmTokenHash: `hash-${Date.now()}`,
				confirmExpiresAt: new Date(Date.now() + 3_600_000)
			})
			.returning({ id: subscription.id });

		expect(row?.id).toBeTruthy();
		await db.delete(subscription).where(eq(subscription.id, row!.id));
	});

	it('accepts a well-formed confirmed row', async () => {
		const [row] = await db
			.insert(subscription)
			.values({
				email: `confirmed-${Date.now()}@example.test`,
				locale: 'de',
				confirmedAt: new Date()
			})
			.returning({ id: subscription.id });

		expect(row?.id).toBeTruthy();
		await db.delete(subscription).where(eq(subscription.id, row!.id));
	});

	it('rejects a confirmed row that kept its confirmation token', async () => {
		const cause = await rejectionCause(
			db.insert(subscription).values({
				email: `halfa-${Date.now()}@example.test`,
				locale: 'de',
				confirmedAt: new Date(),
				confirmTokenHash: `hash-${Date.now()}`
			})
		);
		expect(cause).toContain('subscription_confirm_token_check');
	});

	it('rejects a confirmed row that kept its confirmation expiry', async () => {
		const cause = await rejectionCause(
			db.insert(subscription).values({
				email: `halfb-${Date.now()}@example.test`,
				locale: 'de',
				confirmedAt: new Date(),
				confirmExpiresAt: new Date()
			})
		);
		expect(cause).toContain('subscription_confirm_expires_check');
	});
});

async function topicsOf(id: string): Promise<string[]> {
	const rows = await db
		.select({ topic: subscriptionTopic.topic })
		.from(subscriptionTopic)
		.where(eq(subscriptionTopic.subscriptionId, id))
		.orderBy(asc(subscriptionTopic.topic));
	return rows.map((row) => row.topic);
}

async function cursorsOf(id: string): Promise<Record<string, Date>> {
	const rows = await db
		.select({ topic: subscriptionTopic.topic, at: subscriptionTopic.lastNotifiedAt })
		.from(subscriptionTopic)
		.where(eq(subscriptionTopic.subscriptionId, id));
	return Object.fromEntries(rows.map((row) => [row.topic, row.at]));
}

describe('subscribe', () => {
	it('creates an unconfirmed row with its topics', async () => {
		const email = `create-${Date.now()}@example.test`;
		const result = await subscribe(db, {
			email,
			locale: 'de',
			topics: ['advisory', 'document'],
			origin: {}
		});

		expect(result.kind).toBe('created');
		expect(await topicsOf(result.subscriptionId)).toEqual(['advisory', 'document']);
		await db.delete(subscription).where(eq(subscription.id, result.subscriptionId));
	});

	it('lowercases the address so the unique constraint is the real one', async () => {
		const stamp = Date.now();
		const first = await subscribe(db, {
			email: `Mixed-${stamp}@Example.Test`,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		const second = await subscribe(db, {
			email: `mixed-${stamp}@example.test`,
			locale: 'de',
			topics: ['document'],
			origin: {}
		});

		expect(second.subscriptionId).toBe(first.subscriptionId);
		expect(second.kind).toBe('resent');
		await db.delete(subscription).where(eq(subscription.id, first.subscriptionId));
	});

	it('replaces the topics and reissues the token on an unconfirmed row', async () => {
		const email = `resend-${Date.now()}@example.test`;
		const first = await subscribe(db, {
			email,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		const second = await subscribe(db, {
			email,
			locale: 'en',
			topics: ['certification', 'document'],
			origin: {}
		});

		if (first.kind === 'already' || second.kind === 'already') {
			throw new Error('fixture produced the wrong outcome');
		}
		expect(second.kind).toBe('resent');
		expect(second.subscriptionId).toBe(first.subscriptionId);
		expect(second.confirmToken).not.toBe(first.confirmToken);
		expect(await topicsOf(first.subscriptionId)).toEqual(['certification', 'document']);

		const [row] = await db
			.select({ locale: subscription.locale })
			.from(subscription)
			.where(eq(subscription.id, first.subscriptionId));
		expect(row?.locale).toBe('en');

		await db.delete(subscription).where(eq(subscription.id, first.subscriptionId));
	});

	it('changes nothing when the address is already confirmed', async () => {
		const email = `already-${Date.now()}@example.test`;
		const created = await subscribe(db, {
			email,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});

		await db
			.update(subscription)
			.set({
				confirmedAt: new Date(),
				confirmTokenHash: null,
				confirmExpiresAt: null
			})
			.where(eq(subscription.id, created.subscriptionId));

		const again = await subscribe(db, {
			email,
			locale: 'en',
			topics: ['document', 'subprocessor'],
			origin: {}
		});

		expect(again.kind).toBe('already');
		expect(again.subscriptionId).toBe(created.subscriptionId);
		expect(await topicsOf(created.subscriptionId)).toEqual(['advisory']);

		const [row] = await db
			.select({ locale: subscription.locale, hash: subscription.confirmTokenHash })
			.from(subscription)
			.where(eq(subscription.id, created.subscriptionId));
		expect(row?.locale).toBe('de');
		expect(row?.hash).toBeNull();

		await db.delete(subscription).where(eq(subscription.id, created.subscriptionId));
	});
});

describe('confirmSubscription', () => {
	it('confirms once and starts every topic at the confirmation', async () => {
		const email = `confirm-${Date.now()}@example.test`;
		const created = await subscribe(db, {
			email,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		const token = created.kind === 'created' ? created.confirmToken : '';
		await db
			.update(subscriptionTopic)
			.set({ lastNotifiedAt: new Date('2020-01-01T00:00:00Z') })
			.where(eq(subscriptionTopic.subscriptionId, created.subscriptionId));

		const confirmed = await confirmSubscription(db, token, {});

		expect(confirmed?.subscriptionId).toBe(created.subscriptionId);
		expect(confirmed?.email).toBe(email);

		const [row] = await db
			.select()
			.from(subscription)
			.where(eq(subscription.id, created.subscriptionId));
		expect(row?.confirmedAt).toBeTruthy();
		expect(row?.confirmTokenHash).toBeNull();
		expect(row?.confirmExpiresAt).toBeNull();
		expect(await cursorsOf(created.subscriptionId)).toEqual({ advisory: row!.confirmedAt });

		expect(await confirmSubscription(db, token, {})).toBeNull();

		await db.delete(subscription).where(eq(subscription.id, created.subscriptionId));
	});

	it('refuses an expired token', async () => {
		const email = `expired-${Date.now()}@example.test`;
		const created = await subscribe(db, {
			email,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		const token = created.kind === 'created' ? created.confirmToken : '';

		await db
			.update(subscription)
			.set({ confirmExpiresAt: new Date(Date.now() - 1000) })
			.where(eq(subscription.id, created.subscriptionId));

		expect(await confirmSubscription(db, token, {})).toBeNull();
		await db.delete(subscription).where(eq(subscription.id, created.subscriptionId));
	});

	it('refuses an unknown token', async () => {
		expect(await confirmSubscription(db, 'not-a-token', {})).toBeNull();
	});
});

describe('managing a subscription', () => {
	async function confirmed(topics: UpdateKind[] = ['advisory']) {
		const email = `manage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
		const created = await subscribe(db, { email, locale: 'de', topics, origin: {} });
		const token = created.kind === 'created' ? created.confirmToken : '';
		const result = await confirmSubscription(db, token, {});
		if (!result) throw new Error('fixture failed to confirm');
		const issued = await issueManageToken(db, result.subscriptionId);
		return { ...result, manageToken: issued!.token };
	}

	it('reads a subscription back by its manage token', async () => {
		const it = await confirmed(['advisory', 'document']);
		const found = await subscriptionByManageToken(db, it.manageToken);

		expect(found?.id).toBe(it.subscriptionId);
		expect(found?.topics).toEqual(['advisory', 'document']);
		expect(await subscriptionByManageToken(db, 'wrong')).toBeNull();

		await db.delete(subscription).where(eq(subscription.id, it.subscriptionId));
	});

	it('starts an added topic at the save and leaves a kept one where it was', async () => {
		const it = await confirmed(['advisory', 'document']);
		const earlier = new Date('2020-01-01T00:00:00Z');
		await db
			.update(subscriptionTopic)
			.set({ lastNotifiedAt: earlier })
			.where(eq(subscriptionTopic.subscriptionId, it.subscriptionId));

		const before = Date.now();
		await saveSubscription(
			db,
			it.subscriptionId,
			{
				locale: 'en',
				topics: ['document', 'subprocessor']
			},
			{}
		);

		const [row] = await db
			.select()
			.from(subscription)
			.where(eq(subscription.id, it.subscriptionId));
		expect(row?.locale).toBe('en');
		const cursors = await cursorsOf(it.subscriptionId);
		expect(Object.keys(cursors).sort()).toEqual(['document', 'subprocessor']);
		expect(cursors.document).toEqual(earlier);
		expect(cursors.subprocessor!.getTime()).toBeGreaterThanOrEqual(before);

		await db.delete(subscription).where(eq(subscription.id, it.subscriptionId));
	});

	it('deletes the row and cascades its topics on unsubscribe', async () => {
		const it = await confirmed(['advisory', 'document']);
		await unsubscribe(db, it.subscriptionId);

		const rows = await db.select().from(subscription).where(eq(subscription.id, it.subscriptionId));
		expect(rows).toHaveLength(0);
		expect(await topicsOf(it.subscriptionId)).toEqual([]);
	});
});

describe('what the log keeps of a subscription that is gone', () => {
	const origin = { ip: '203.0.113.21', ua: 'Subscriber Browser' };
	const traces = async (id: string) =>
		(await queryEvents(db, { subjectType: 'subscription', subjectId: id })).map(
			({ action, ip, ua }) => ({ action, ip, ua })
		);

	async function subscribed(topics: UpdateKind[] = ['advisory']) {
		const email = `traced-${randomUUID()}@example.test`;
		const result = await subscribe(db, { email, locale: 'de', topics, origin });
		if (result.kind !== 'created') throw new Error('expected a new subscription');
		return { email, id: result.subscriptionId, token: result.confirmToken };
	}

	it('is neither address nor browser once the person unsubscribes', async () => {
		const leaving = await subscribed();
		const staying = await subscribed();
		for (const { id, token } of [leaving, staying]) {
			await confirmSubscription(db, token, origin);
			await saveSubscription(db, id, { locale: 'de', topics: ['document'] }, origin);
		}
		expect((await traces(leaving.id)).map(({ ip }) => ip)).toEqual(Array(3).fill(origin.ip));

		await unsubscribe(db, leaving.id);

		const left = await traces(leaving.id);
		expect(left.map(({ action }) => action).sort()).toEqual([
			'subscription.confirmed',
			'subscription.requested',
			'subscription.topics_changed',
			'subscription.unsubscribed'
		]);
		for (const { action, ip, ua } of left)
			expect({ ip, ua }, action).toEqual({ ip: null, ua: null });
		for (const { ip, ua } of await traces(staying.id)) expect({ ip, ua }).toEqual(origin);
		await db.delete(subscription).where(eq(subscription.id, staying.id));
	});

	it('is neither address nor browser once an unconfirmed one is swept', async () => {
		const { id } = await subscribed();
		await db
			.update(subscription)
			.set({ confirmExpiresAt: new Date(Date.now() - 1000) })
			.where(eq(subscription.id, id));

		await sweepUnconfirmedSubscriptions(db);

		expect(await traces(id)).toEqual([{ action: 'subscription.requested', ip: null, ua: null }]);
	});
});

describe('sweepUnconfirmedSubscriptions', () => {
	it('deletes expired unconfirmed rows and spares confirmed ones', async () => {
		const stale = await subscribe(db, {
			email: `stale-${Date.now()}@example.test`,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		await db
			.update(subscription)
			.set({ confirmExpiresAt: new Date(Date.now() - 1000) })
			.where(eq(subscription.id, stale.subscriptionId));

		const live = await subscribe(db, {
			email: `live-${Date.now()}@example.test`,
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});
		const confirmedRow = await confirmSubscription(
			db,
			live.kind === 'created' ? live.confirmToken : '',
			{}
		);

		await sweepUnconfirmedSubscriptions(db);

		expect(
			await db.select().from(subscription).where(eq(subscription.id, stale.subscriptionId))
		).toHaveLength(0);
		expect(
			await db.select().from(subscription).where(eq(subscription.id, confirmedRow!.subscriptionId))
		).toHaveLength(1);

		await db.delete(subscription).where(eq(subscription.id, confirmedRow!.subscriptionId));
	});
});

describe('the audit trail the routes write (spec §10.1, §10.2, §14)', () => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function fakeEvent(fields: Record<string, string | string[]>, locale = 'de'): any {
		const body = new URLSearchParams();
		for (const [key, value] of Object.entries(fields)) {
			for (const v of Array.isArray(value) ? value : [value]) body.append(key, v);
		}
		// A fresh IP per call: a shared one would trip the subscribe limit.
		const ip = `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
		return {
			request: new Request('https://trust.example.test/', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'user-agent': 'vitest-audit-trail'
				},
				body: body.toString()
			}),
			locals: { locale },
			getClientAddress: () => ip,
			params: {},
			url: new URL('https://trust.example.test/'),
			setHeaders: () => {}
		};
	}

	// The actions answer success by throwing a redirect.
	async function expectRedirect(run: () => unknown): Promise<void> {
		try {
			await run();
			throw new Error('expected the action to redirect');
		} catch (err) {
			if (!isRedirect(err)) throw err;
		}
	}

	function tokenFrom(url: string): string {
		return new URL(url).searchParams.get('token') ?? '';
	}

	async function idFor(email: string): Promise<string> {
		const [row] = await db
			.select({ id: subscription.id })
			.from(subscription)
			.where(eq(subscription.email, email));
		if (!row) throw new Error(`no subscription row for ${email}`);
		return row.id;
	}

	/** A string search, so an address in a `meta` field added later is caught too. */
	function assertNoAddress(meta: unknown, email: string): void {
		expect(JSON.stringify(meta ?? null).toLowerCase()).not.toContain(email.toLowerCase());
	}

	async function confirmedSubscriber(
		email: string,
		topics: string[] = ['advisory']
	): Promise<{ id: string; manageToken: string }> {
		await subscribeActions.default!(fakeEvent({ email, topics }));
		const confirmUrl = await lastMailUrl(db, email, 'subscription_confirm');
		await confirmActions.default!(fakeEvent({ token: tokenFrom(confirmUrl) }));
		const id = await idFor(email);
		const issued = await issueManageToken(db, id);
		return { id, manageToken: issued!.token };
	}

	it('records subscription.requested for a fresh address, with no address in meta', async () => {
		const email = `audit-req-${Date.now()}@example.test`;

		const result = await subscribeActions.default!(fakeEvent({ email, topics: ['advisory'] }));
		expect(result).toEqual({ submitted: true });

		const id = await idFor(email);
		const events = await queryEvents(db, { subjectType: 'subscription', subjectId: id });
		expect(events).toHaveLength(1);
		const [event] = events;

		expect(event!.action).toBe('subscription.requested');
		expect(event!.actorType).toBe('system');
		expect(event!.actorId).toBeNull();
		expect(event!.subjectType).toBe('subscription');
		expect(event!.subjectId).toBe(id);
		expect(event!.meta).toEqual({ topicCount: 1 });
		assertNoAddress(event!.meta, email);

		await db.delete(subscription).where(eq(subscription.id, id));
	});

	it('records subscription.confirmed with the subscription as actor and no meta', async () => {
		const email = `audit-conf-${Date.now()}@example.test`;
		const { id } = await confirmedSubscriber(email);

		const events = await queryEvents(db, {
			subjectType: 'subscription',
			subjectId: id,
			action: 'subscription.confirmed'
		});
		expect(events).toHaveLength(1);
		const [event] = events;

		expect(event!.actorType).toBe('subscriber');
		expect(event!.actorId).toBe(id);
		expect(event!.subjectType).toBe('subscription');
		expect(event!.subjectId).toBe(id);
		expect(event!.meta).toBeNull();
		assertNoAddress(event!.meta, email);

		await db.delete(subscription).where(eq(subscription.id, id));
	});

	it('records subscription.topics_changed on a manage save, with a count and locale but no address', async () => {
		const email = `audit-save-${Date.now()}@example.test`;
		const { id, manageToken } = await confirmedSubscriber(email);

		await expectRedirect(() =>
			manageActions.save!(
				fakeEvent({ token: manageToken, topics: ['document', 'subprocessor'], locale: 'de' })
			)
		);

		const events = await queryEvents(db, {
			subjectType: 'subscription',
			subjectId: id,
			action: 'subscription.topics_changed'
		});
		expect(events).toHaveLength(1);
		const [event] = events;

		expect(event!.actorType).toBe('subscriber');
		expect(event!.actorId).toBe(id);
		expect(event!.subjectType).toBe('subscription');
		expect(event!.subjectId).toBe(id);
		expect(event!.meta).toEqual({ topicCount: 2, locale: 'de' });
		assertNoAddress(event!.meta, email);

		await db.delete(subscription).where(eq(subscription.id, id));
	});

	it('records subscription.unsubscribed with no meta and no address', async () => {
		const email = `audit-unsub-${Date.now()}@example.test`;
		const { id, manageToken } = await confirmedSubscriber(email);

		await expectRedirect(() => manageActions.unsubscribe!(fakeEvent({ token: manageToken })));

		const events = await queryEvents(db, {
			subjectType: 'subscription',
			subjectId: id,
			action: 'subscription.unsubscribed'
		});
		expect(events).toHaveLength(1);
		const [event] = events;

		expect(event!.actorType).toBe('subscriber');
		expect(event!.actorId).toBe(id);
		expect(event!.subjectType).toBe('subscription');
		expect(event!.subjectId).toBe(id);
		expect(event!.meta).toBeNull();
		assertNoAddress(event!.meta, email);
	});

	it('writes no audit event when re-subscribing an already-confirmed address', async () => {
		const email = `audit-already-${Date.now()}@example.test`;
		const { id } = await confirmedSubscriber(email);

		const before = await queryEvents(db, { subjectType: 'subscription', subjectId: id });
		expect(before).toHaveLength(2);

		const result = await subscribeActions.default!(fakeEvent({ email, topics: ['document'] }));
		expect(result).toEqual({ submitted: true });

		const after = await queryEvents(db, { subjectType: 'subscription', subjectId: id });
		expect(after).toHaveLength(before.length);

		const topics = await db
			.select({ topic: subscriptionTopic.topic })
			.from(subscriptionTopic)
			.where(eq(subscriptionTopic.subscriptionId, id));
		expect(topics.map((t) => t.topic)).toEqual(['advisory']);

		await db.delete(subscription).where(eq(subscription.id, id));
	});
});
