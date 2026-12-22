import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { magicLink, requester } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import { requestSignInLink, upsertRequester } from '../../src/lib/server/identity/requester';

let db: Db;
let close: () => Promise<void>;

// Links first: `magic_link.requester_id` references the requesters.
const createdRequesterIds: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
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
			ttlMinutes: 30,
			ip: null,
			ua: null
		});

		expect(issued).not.toBeNull();
		expect(issued?.requesterId).toBe(person.id);

		const consumed = await consumeSignInLink(db, {
			token: issued!.token,
			ip: null,
			ua: null
		});
		expect(consumed?.requesterId).toBe(person.id);
	});

	it('returns nothing for an address it does not know, and writes no link', async () => {
		const before = await db.select({ id: magicLink.id }).from(magicLink);

		const issued = await requestSignInLink(db, {
			email: `unknown-${randomUUID()}@acme.example`,
			ttlMinutes: 30,
			ip: null,
			ua: null
		});

		expect(issued).toBeNull();
		const after = await db.select({ id: magicLink.id }).from(magicLink);
		expect(after).toHaveLength(before.length);
	});

	it('carries the requester their stored locale, not the one that asked', async () => {
		const person = await seedRequester('en');

		const issued = await requestSignInLink(db, {
			email: person.email,
			ttlMinutes: 30,
			ip: null,
			ua: null
		});

		expect(issued?.locale).toBe('en');
	});

	it('matches a known address case-insensitively, as the requester table stores it', async () => {
		const person = await seedRequester();

		const issued = await requestSignInLink(db, {
			email: person.email.toUpperCase(),
			ttlMinutes: 30,
			ip: null,
			ua: null
		});

		expect(issued?.requesterId).toBe(person.id);
	});

	it('records the request without putting the address anywhere it cannot be erased', async () => {
		const person = await seedRequester();

		await requestSignInLink(db, {
			email: person.email,
			ttlMinutes: 30,
			ip: '198.51.100.7',
			ua: 'probe/1.0'
		});

		const events = await queryEvents(db, {
			action: 'requester.sign_in_requested',
			subjectId: person.id
		});

		expect(events).toHaveLength(1);
		const event = events[0];
		expect(event?.actorType).toBe('system');
		expect(event?.ip).toBe('198.51.100.7');
		expect(JSON.stringify(event?.meta ?? {})).not.toContain(person.email);
	});

	it('does not record anything for an address it does not know', async () => {
		const before = await queryEvents(db, { action: 'requester.sign_in_requested', limit: 500 });

		await requestSignInLink(db, {
			email: `unknown-${randomUUID()}@acme.example`,
			ttlMinutes: 30,
			ip: null,
			ua: null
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
			ttlMinutes: 30,
			ip: null,
			ua: null
		});

		expect(issued).toBeNull();
	});
});
