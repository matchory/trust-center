import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { magicLink, outboundEmail, requester } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import { requestSignInLink, upsertRequester } from '../../src/lib/server/identity/requester';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;

// Only the requesters this file mints. `magic_link.requester_id` references
// them, so links go first; audit rows cannot be deleted at all (the append-only
// triggers, drizzle/0003-0004), which is why nothing here asserts on a global
// event count.
const createdRequesterIds: string[] = [];
let cleanUpMail: () => Promise<void>;

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);
});

afterAll(async () => {
	await cleanUpMail();
	await db.delete(magicLink).where(inArray(magicLink.requesterId, createdRequesterIds));
	await db.delete(requester).where(inArray(requester.id, createdRequesterIds));
	await close();
});

async function seedRequester(locale = 'de') {
	const email = `resume-${randomUUID()}@acme.example`;
	const row = await upsertRequester(db, {
		email,
		name: 'A Person',
		company: 'Acme GmbH',
		locale
	});
	createdRequesterIds.push(row.id);
	return row;
}

describe('requestSignInLink', () => {
	it('issues a link a known requester can actually sign in with', async () => {
		const person = await seedRequester();

		const issued = await requestSignInLink(db, {
			email: person.email,
			origin: {}
		});

		expect(issued).not.toBeNull();
		expect(issued?.requesterId).toBe(person.id);

		// The point of the whole item: the token has to be one the existing
		// consuming path accepts, not merely a row in a table.
		const consumed = await consumeSignInLink(db, {
			token: issued!.token,
			ip: null,
			ua: null
		});
		expect(consumed?.requesterId).toBe(person.id);
	});

	// Enumeration resistance lives in the route's response, but it rests on this:
	// an unknown address must leave no trace to time or to observe.
	it('returns nothing for an address it does not know, and writes no link', async () => {
		const before = await db.select({ id: magicLink.id }).from(magicLink);

		const issued = await requestSignInLink(db, {
			email: `unknown-${randomUUID()}@acme.example`,
			origin: {}
		});

		expect(issued).toBeNull();
		const after = await db.select({ id: magicLink.id }).from(magicLink);
		expect(after).toHaveLength(before.length);
	});

	it('mails the link in the stored locale, not the one that asked', async () => {
		const person = await seedRequester('en');

		const issued = await requestSignInLink(db, {
			email: person.email,
			origin: {}
		});

		const [mail] = await db
			.select({ locale: outboundEmail.locale, payload: outboundEmail.payload })
			.from(outboundEmail)
			.where(eq(outboundEmail.to, person.email));
		expect(mail?.locale).toBe('en');
		expect(JSON.stringify(mail?.payload)).toContain(encodeURIComponent(issued!.token));
		expect(JSON.stringify(mail?.payload)).toContain('/en/access/verify');
	});

	it('matches a known address case-insensitively, as the requester table stores it', async () => {
		const person = await seedRequester();

		const issued = await requestSignInLink(db, {
			email: person.email.toUpperCase(),
			origin: {}
		});

		expect(issued?.requesterId).toBe(person.id);
	});

	it('records the request without putting the address anywhere it cannot be erased', async () => {
		const person = await seedRequester();

		await requestSignInLink(db, {
			email: person.email,
			origin: { ip: '198.51.100.7', ua: 'probe/1.0' }
		});

		const events = await queryEvents(db, {
			action: 'requester.sign_in_requested',
			subjectId: person.id
		});

		expect(events).toHaveLength(1);
		const event = events[0];
		// `system`, not `requester`: nobody has proven control of that mailbox yet.
		// The same reasoning `access_request.submitted` uses.
		expect(event?.actorType).toBe('system');
		expect(event?.ip).toBe('198.51.100.7');
		// Spec §10 confines requester personal data to ip, ua and actor_id — the
		// three columns erasure can clear. An address in `meta` would be published
		// to every activity:read consumer and unreachable by the erasure path.
		expect(JSON.stringify(event?.meta ?? {})).not.toContain(person.email);
	});

	it('does not record anything for an address it does not know', async () => {
		const before = await queryEvents(db, { action: 'requester.sign_in_requested', limit: 500 });

		await requestSignInLink(db, {
			email: `unknown-${randomUUID()}@acme.example`,
			origin: {}
		});

		const after = await queryEvents(db, { action: 'requester.sign_in_requested', limit: 500 });
		expect(after).toHaveLength(before.length);
	});
});

describe('the requester lookup the resume form depends on', () => {
	it('finds nothing once a requester row is gone', async () => {
		const person = await seedRequester();
		await db.delete(magicLink).where(eq(magicLink.requesterId, person.id));
		await db.delete(requester).where(eq(requester.id, person.id));

		const issued = await requestSignInLink(db, {
			email: person.email,
			origin: {}
		});

		expect(issued).toBeNull();
	});
});
