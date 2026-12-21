import { randomUUID } from 'node:crypto';
import { and, eq, inArray, like, or } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideRequest } from '../../src/lib/server/access/decide';
import { revokeGrant } from '../../src/lib/server/access/grants';
import { createGroup, deleteGroup } from '../../src/lib/server/access/groups';
import { inviteRequester } from '../../src/lib/server/access/invite';
import { createLabel, deleteLabel } from '../../src/lib/server/access/labels';
import { createRule, deleteRule } from '../../src/lib/server/access/rules';
import { saveAccessSettings, getAccessSettings } from '../../src/lib/server/access/settings';
import { submitRequest } from '../../src/lib/server/access/submit';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { createRequesterSession, signOutRequester } from '../../src/lib/server/identity/requester';
import { subscribe, unsubscribe } from '../../src/lib/server/subscriptions';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGroup,
	accessRequest,
	accessRule,
	auditEvent,
	document,
	label,
	magicLink,
	outboundEmail,
	requester,
	staffUser,
	subscription
} from '../../src/lib/server/db/schema';
import { seedDocument, seedGrant, seedRequester, seedStaff } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { failingInsert } from '../helpers/failing-insert';

/**
 * A write and what it owes — its mail, its event — commit together or not at
 * all. Each case fails the one step after the write and asserts the write is
 * gone with it: queued after the commit, a decision stood with nobody told and
 * its retry refused as already decided; recorded after the commit, a change
 * stood with nothing in the log to say who made it.
 */

const STAFF_ADDRESS = 'staff@atomic.example';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let staffId: string;
let docId: string;
const domain = `atomic-${randomUUID().slice(0, 8)}.example`;

beforeAll(async () => {
	useTestConfig({ STAFF_NOTIFICATION_EMAIL: STAFF_ADDRESS });
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);
	staffId = await seedStaff(db);
	docId = await seedDocument(db, { slug: `atomic-${randomUUID().slice(0, 8)}`, tier: 'request' });
});

afterAll(async () => {
	await cleanUpMail();
	const people = await db
		.select({ id: requester.id })
		.from(requester)
		.where(eq(requester.companyDomain, domain));
	const ids = people.map((row) => row.id);
	const requests = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(
			or(
				like(accessRequest.submittedEmail, `%@${domain}`),
				ids.length > 0 ? inArray(accessRequest.requesterId, ids) : undefined
			)
		);
	const requestIds = requests.map((row) => row.id);
	if (requestIds.length > 0) {
		await db.delete(magicLink).where(inArray(magicLink.requestId, requestIds));
		await db.delete(accessGrant).where(inArray(accessGrant.requestId, requestIds));
		await db.delete(accessRequest).where(inArray(accessRequest.id, requestIds));
	}
	if (ids.length > 0) {
		await db.delete(accessGrant).where(inArray(accessGrant.requesterId, ids));
		await db.delete(magicLink).where(inArray(magicLink.requesterId, ids));
		await db.delete(requester).where(inArray(requester.id, ids));
	}
	await db.delete(subscription).where(like(subscription.email, `%@${domain}`));
	await db.delete(document).where(eq(document.id, docId));
	await db.delete(staffUser).where(eq(staffUser.id, staffId));
	await close();
});

const address = () => `person-${randomUUID().slice(0, 8)}@${domain}`;

async function submitted(email = address()) {
	return submitRequest(db, {
		email,
		name: 'A Person',
		company: 'Atomic GmbH',
		justification: null,
		documentIds: [docId],
		tiers: [],
		locale: 'de',
		origin: {}
	});
}

/** A verified request no rule decided, waiting for a person. */
async function pending(): Promise<string> {
	const { requestId, magicLinkToken } = await submitted();
	const verified = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'de'
	});
	if (!verified.ok || verified.status !== 'pending') throw new Error('fixture is not pending');
	return requestId;
}

function approve(handle: Db, requestId: string) {
	return decideRequest(handle, {
		requestId,
		staff: { id: staffId },
		origin: {},
		decision: 'approve',
		documentIds: [docId],
		tiers: [],
		groupIds: [],
		termDays: 30,
		reason: null,
		requirements: []
	});
}

async function events(subjectId: string, action: string) {
	return db
		.select({ id: auditEvent.id })
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectId, subjectId), eq(auditEvent.action, action)));
}

describe('a write whose mail cannot be queued', () => {
	it('leaves a decision undecided, so the retry decides it and tells them', async () => {
		const requestId = await pending();

		await expect(approve(failingInsert(db, outboundEmail), requestId)).rejects.toThrow();

		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row!.status).toBe('pending');
		expect(
			await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
		).toHaveLength(0);
		expect(await events(requestId, 'access_request.approved')).toHaveLength(0);

		const decided = await approve(db, requestId);
		expect(decided?.status).toBe('approved');
		const [person] = await db
			.select({ email: requester.email })
			.from(requester)
			.where(eq(requester.id, row!.requesterId!));
		const told = await db
			.select({ template: outboundEmail.template })
			.from(outboundEmail)
			.where(
				and(eq(outboundEmail.to, person!.email), eq(outboundEmail.template, 'request_approved'))
			);
		expect(told).toHaveLength(1);
	});

	it('invites nobody', async () => {
		const email = address();

		await expect(
			inviteRequester(failingInsert(db, outboundEmail), {
				email,
				name: '',
				company: '',
				locale: 'de',
				documentIds: [docId],
				tiers: [],
				groupIds: [],
				termDays: 30,
				staffUserId: staffId,
				origin: {}
			})
		).rejects.toThrow();

		expect(await db.select().from(requester).where(eq(requester.email, email))).toHaveLength(0);
	});

	it('leaves a verification unspent, so the link still works', async () => {
		const { requestId, magicLinkToken } = await submitted();
		const verify = (handle: Db) =>
			verifyRequest(handle, { token: magicLinkToken, ip: null, ua: null, locale: 'de' });

		// The staff notification is the mail that fails here: the request is one
		// no rule decides, so it waits for a person.
		await expect(verify(failingInsert(db, outboundEmail))).rejects.toThrow();
		const [row] = await db.select().from(accessRequest).where(eq(accessRequest.id, requestId));
		expect(row!.status).toBe('unverified');

		expect(await verify(db)).toMatchObject({ ok: true, status: 'pending' });
	});

	it('files no request the submitter was never sent a link for', async () => {
		const other = address();
		await expect(
			submitRequest(failingInsert(db, outboundEmail), {
				email: other,
				name: 'A Person',
				company: 'Atomic GmbH',
				justification: null,
				documentIds: [docId],
				tiers: [],
				locale: 'de',
				origin: {}
			})
		).rejects.toThrow();
		expect(
			await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, other))
		).toHaveLength(0);
	});
});

describe('a console write whose event cannot be recorded', () => {
	const by = () => ({ staffId });

	it('creates no rule', async () => {
		const pattern = `${randomUUID().slice(0, 8)}.${domain}`;
		const rule = {
			pattern,
			action: 'review' as const,
			tiers: [],
			priority: 100,
			requiredLabelId: null,
			note: null
		};

		await expect(createRule(failingInsert(db, auditEvent), rule, by())).rejects.toThrow();
		expect(await db.select().from(accessRule).where(eq(accessRule.pattern, pattern))).toHaveLength(
			0
		);

		const id = await createRule(db, rule, by());
		expect(await events(id, 'access_rule.created')).toHaveLength(1);

		// A second delete finds nothing, and records nothing.
		expect(await deleteRule(db, id, by())).toBe(true);
		expect(await deleteRule(db, id, by())).toBe(false);
		expect(await events(id, 'access_rule.deleted')).toHaveLength(1);
	});

	it('creates no label', async () => {
		const key = `atomic-${randomUUID().slice(0, 8)}`;

		await expect(
			createLabel(failingInsert(db, auditEvent), { key, description: null }, by())
		).rejects.toThrow();
		expect(await db.select().from(label).where(eq(label.key, key))).toHaveLength(0);

		const id = await createLabel(db, { key, description: null }, by());
		expect(await deleteLabel(db, id, by())).toBe(true);
	});

	it('revokes no grant', async () => {
		const grantId = await seedGrant(db, {
			requesterId: await seedRequester(db, { email: address() })
		});

		await expect(revokeGrant(failingInsert(db, auditEvent), grantId, by())).rejects.toThrow();
		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(row!.revokedAt).toBeNull();

		expect(await revokeGrant(db, grantId, by())).toBe(true);
		expect(await revokeGrant(db, grantId, by())).toBe(false);
		expect(await events(grantId, 'access_grant.revoked')).toHaveLength(1);
	});

	it('saves no access settings', async () => {
		const before = await getAccessSettings(db);

		await expect(
			saveAccessSettings(
				failingInsert(db, auditEvent),
				{ ...before, grantDefaultDays: before.grantDefaultDays + 1 },
				by()
			)
		).rejects.toThrow();
		expect(await getAccessSettings(db)).toEqual(before);
	});
});

describe('two of the same write at once', () => {
	const by = () => ({ staffId });

	/**
	 * Runs `writes` while another transaction holds `row` locked, then lets go:
	 * both writes have read before either can write, which is the interleaving a
	 * double submit only sometimes produces.
	 */
	async function racing<T>(lockRow: (tx: Db) => Promise<unknown>, writes: () => Promise<T>[]) {
		let release!: () => void;
		let locked!: () => void;
		const held = new Promise<void>((resolve) => (locked = resolve));
		const holder = db.transaction(async (tx) => {
			await lockRow(tx);
			locked();
			await new Promise<void>((resolve) => (release = resolve));
		});
		await held;
		const running = writes();
		await new Promise((resolve) => setTimeout(resolve, 250));
		release();
		await holder;
		return Promise.all(running);
	}

	it('records one deletion of a rule deleted twice', async () => {
		const id = await createRule(
			db,
			{
				pattern: `${randomUUID().slice(0, 8)}.${domain}`,
				action: 'review',
				tiers: [],
				priority: 100,
				requiredLabelId: null,
				note: null
			},
			by()
		);

		const results = await racing(
			(tx) => tx.select().from(accessRule).where(eq(accessRule.id, id)).for('update'),
			() => [deleteRule(db, id, by()), deleteRule(db, id, by())]
		);

		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await events(id, 'access_rule.deleted')).toHaveLength(1);
	});

	it('records one deletion of a group deleted twice', async () => {
		const id = await createGroup(
			db,
			{ slug: `atomic-${randomUUID().slice(0, 8)}`, position: 0 },
			by()
		);

		const results = await racing(
			(tx) => tx.select().from(accessGroup).where(eq(accessGroup.id, id)).for('update'),
			() => [deleteGroup(db, id, by()), deleteGroup(db, id, by())]
		);

		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await events(id, 'access_group.deleted')).toHaveLength(1);
	});

	it('records one unsubscribe for two presses of the button', async () => {
		const { subscriptionId } = await subscribe(db, {
			email: address(),
			locale: 'de',
			topics: ['advisory'],
			origin: {}
		});

		await Promise.all([unsubscribe(db, subscriptionId, {}), unsubscribe(db, subscriptionId, {})]);

		expect(await events(subscriptionId, 'subscription.unsubscribed')).toHaveLength(1);
	});

	it('records one sign-out for two', async () => {
		const requesterId = await seedRequester(db, { email: address() });
		const { token } = await createRequesterSession(db, { requesterId, ttlHours: 1 });
		const signOut = () => signOutRequester(db, { token, requesterId, origin: {} });

		await Promise.all([signOut(), signOut()]);

		expect(await events(requesterId, 'requester.signed_out')).toHaveLength(1);
	});

	it('records one change of a setting saved twice', async () => {
		const before = await getAccessSettings(db);
		const changed = { ...before, refusesPersonalEmail: !before.refusesPersonalEmail };
		const count = async () =>
			(
				await db
					.select({ id: auditEvent.id })
					.from(auditEvent)
					.where(eq(auditEvent.action, 'settings.access.personal_email_notice_set'))
			).length;
		const was = await count();

		await Promise.all([
			saveAccessSettings(db, changed, by()),
			saveAccessSettings(db, changed, by())
		]);

		expect((await count()) - was).toBe(1);
		await saveAccessSettings(db, before, by());
	});
});
