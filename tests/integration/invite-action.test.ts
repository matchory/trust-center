import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedDocument, seedGrant, seedRequester, seedStaff } from '../setup/fixtures';

// Unless a test seeds one, every submit names a document that does not exist, so one that passes the
// form's checks is still refused for its scope and leaves no requester behind.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'invite-action-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

const staffIds: string[] = [];
const requesterIds: string[] = [];
const documentIds: string[] = [];

async function staffMember(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staffIds.push(id);
	return id;
}

async function nameableDocument(tier: 'request' | 'nda'): Promise<string> {
	const { db } = await modules();
	const id = await seedDocument(db, { slug: `invite-action-${randomUUID()}`, tier });
	documentIds.push(id);
	return id;
}

afterAll(async () => {
	const { db, schema } = await modules();
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	for (const id of requesterIds) {
		await db.delete(schema.accessGrant).where(eq(schema.accessGrant.requesterId, id));
		await db.delete(schema.requester).where(eq(schema.requester.id, id));
	}
	for (const id of documentIds) {
		const [row] = await db
			.delete(schema.document)
			.where(eq(schema.document.id, id))
			.returning({ categoryId: schema.document.categoryId });
		await db.delete(schema.documentCategory).where(eq(schema.documentCategory.id, row!.categoryId));
	}
	for (const id of staffIds) {
		await db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, rateLimitKey('invite', id)));
		await db.delete(schema.staffUser).where(eq(schema.staffUser.id, id));
	}
});

type Failure = { status: number; data: Record<string, unknown> };

const SESSION = 'session-of-the-invite-action-test';

async function token(staffId: string, options: { session?: string; issuedAt?: number } = {}) {
	const { mintInviteToken } = await import('../../src/lib/server/admin/invite-token');
	return mintInviteToken(options.session ?? SESSION, staffId, options.issuedAt);
}

async function invite(staffId: string, email: string, formToken?: string, empty = false) {
	return post(staffId, formToken, (form) => {
		for (const address of email.split('\n')) {
			form.append('email', address);
			form.append('name', '');
			form.append('company', '');
		}
		if (!empty) form.set('documentIds', randomUUID());
	});
}

async function post(
	staffId: string,
	formToken: string | undefined,
	fill: (form: FormData) => void
) {
	const { actions } = await import('../../src/routes/(admin)/admin/grants/new/+page.server');
	const form = new FormData();
	fill(form);
	form.set('termDays', '30');
	form.set('token', formToken ?? (await token(staffId)));

	const event = fakeRequestEvent({
		params: {},
		locals: { locale: 'en', staff: { id: staffId } } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	const cookies = { get: (name: string) => (name.endsWith('staff_session') ? SESSION : undefined) };
	return (actions.default as (event: unknown) => Promise<unknown>)({ ...event, request, cookies });
}

async function counted(staffId: string): Promise<number> {
	const { db, schema } = await modules();
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const [row] = await db
		.select({ count: schema.rateLimit.count })
		.from(schema.rateLimit)
		.where(eq(schema.rateLimit.key, rateLimitKey('invite', staffId)));
	return row?.count ?? 0;
}

async function charge(staffId: string, count: number): Promise<void> {
	const { db, schema } = await modules();
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	await db
		.insert(schema.rateLimit)
		.values({ key: rateLimitKey('invite', staffId), windowStart: new Date(), count })
		.onConflictDoUpdate({
			target: schema.rateLimit.key,
			set: { count, windowStart: new Date() }
		});
}

const addresses = (count: number) =>
	Array.from({ length: count }, () => `a-${randomUUID()}@invite-action.example`).join('\n');

describe('the invitation form', () => {
	it('refuses a single address longer than an address can be', async () => {
		const staffId = await staffMember();
		const domain = `${Array.from({ length: 120 }, () => 'a').join('.')}.invite-action.example`;

		const tooLong = (await invite(staffId, `someone@${domain}`.padStart(255, 'x'))) as Failure;
		expect(tooLong).toMatchObject({ status: 400, data: { field: 'email' } });

		// Refused for its scope, which shows it passed the address check.
		const fine = (await invite(staffId, addresses(1))) as Failure;
		expect(fine).toMatchObject({ status: 400, data: { field: 'scope' } });
	});

	it('limits how many addresses one staff member invites in an hour', async () => {
		const { MAX_INVITES_PER_HOUR } = await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 1);

		const refused = (await invite(staffId, addresses(2))) as Failure;
		expect(refused).toMatchObject({
			status: 429,
			data: { field: 'email', message: 'throttled', remaining: 1 }
		});
		const one = (await invite(staffId, addresses(1))) as Failure;
		expect(one).toMatchObject({ status: 400, data: { field: 'scope' } });

		const colleague = (await invite(await staffMember(), addresses(2))) as { invited: unknown[] };
		expect(colleague.invited).toHaveLength(2);
	});

	it('does not count a submit it refuses for the hourly limit', async () => {
		const { MAX_INVITES_PER_HOUR, MAX_BULK_INVITES } =
			await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 10);

		const refused = (await invite(staffId, addresses(MAX_BULK_INVITES))) as Failure;
		expect(refused).toMatchObject({
			status: 429,
			data: { field: 'email', message: 'throttled', remaining: 10 }
		});
		expect(await counted(staffId)).toBe(MAX_INVITES_PER_HOUR - 10);

		const fits = (await invite(staffId, addresses(10))) as { invited: unknown[] };
		expect(fits.invited).toHaveLength(10);
	});

	it('does not count an address it skips as already holding access', async () => {
		const { MAX_INVITES_PER_HOUR } = await import('../../src/lib/admin/invite-addresses');
		const { db } = await modules();
		const staffId = await staffMember();
		const held = `held-${randomUUID()}@invite-action.example`;
		const requesterId = await seedRequester(db, { email: held });
		requesterIds.push(requesterId);
		await seedGrant(db, { requesterId });
		await charge(staffId, MAX_INVITES_PER_HOUR - 2);

		const answered = (await invite(staffId, `${held}\n${addresses(2)}`)) as {
			invited: { status: string }[];
		};
		expect(answered.invited.map((row) => row.status)).toEqual(['skipped', 'refused', 'refused']);
	});

	it('gives back what it counted for an address it then refused', async () => {
		const { MAX_INVITES_PER_HOUR } = await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 2);

		const first = (await invite(staffId, addresses(2))) as { invited: { status: string }[] };
		expect(first.invited.map((row) => row.status)).toEqual(['refused', 'refused']);
		expect(await counted(staffId)).toBe(MAX_INVITES_PER_HOUR - 2);
		const single = (await invite(staffId, addresses(1))) as Failure;
		expect(single).toMatchObject({ status: 400, data: { field: 'scope' } });
		expect(await counted(staffId)).toBe(MAX_INVITES_PER_HOUR - 2);
	});

	it('refuses a form with nothing in scope before spending its token or the limit', async () => {
		const staffId = await staffMember();
		const once = await token(staffId);

		const empty = (await invite(staffId, addresses(2), once, true)) as Failure;
		expect(empty).toMatchObject({ status: 400, data: { field: 'scope' } });
		expect(await counted(staffId)).toBe(0);

		const corrected = (await invite(staffId, addresses(2), once)) as { invited: unknown[] };
		expect(corrected.invited).toHaveLength(2);
	});

	it('sends nothing for a form that has already been sent', async () => {
		const staffId = await staffMember();
		const once = await token(staffId);

		const first = (await invite(staffId, addresses(2), once)) as { invited: unknown[] };
		expect(first.invited).toHaveLength(2);
		const spent = await counted(staffId);

		const again = (await invite(staffId, addresses(2), once)) as Failure;
		expect(again).toMatchObject({ status: 409, data: { field: 'token', message: 'already_sent' } });
		expect(await counted(staffId)).toBe(spent);

		const next = String(again.data.token);
		expect(next).not.toBe(once);
		const resent = (await invite(staffId, addresses(2), next)) as { invited: unknown[] };
		expect(resent.invited).toHaveLength(2);
	});

	it('spends the token of a single invitation too', async () => {
		const staffId = await staffMember();
		const once = await token(staffId);

		const first = (await invite(staffId, addresses(1), once)) as Failure;
		expect(first).toMatchObject({ status: 400, data: { field: 'scope' } });
		expect(first.data.token).toEqual(expect.any(String));
		expect(first.data.token).not.toBe(once);

		const again = (await invite(staffId, addresses(1), once)) as Failure;
		expect(again).toMatchObject({ status: 409, data: { field: 'token', message: 'already_sent' } });
	});

	it('keeps a token unspent when the form is refused before anything could be sent', async () => {
		const staffId = await staffMember();
		const once = await token(staffId);

		const invalid = (await invite(staffId, 'not-an-address', once)) as Failure;
		expect(invalid).toMatchObject({ status: 400, data: { field: 'email' } });

		const fine = (await invite(staffId, addresses(1), once)) as Failure;
		expect(fine).toMatchObject({ status: 400, data: { field: 'scope' } });
	});

	it('refuses more addresses than one form may send, from the plain field too', async () => {
		const { MAX_BULK_INVITES } = await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();

		const refused = (await post(staffId, undefined, (form) => {
			form.set('addresses', addresses(MAX_BULK_INVITES + 1).replaceAll('\n', ', '));
			form.set('documentIds', randomUUID());
		})) as Failure;
		expect(refused).toMatchObject({ status: 400, data: { field: 'email', message: 'too_many' } });
		expect(await counted(staffId)).toBe(0);
	});

	it('refuses chips whose names or companies do not line up with their addresses', async () => {
		const staffId = await staffMember();

		const refused = (await post(staffId, undefined, (form) => {
			form.append('email', `a-${randomUUID()}@invite-action.example`);
			form.append('email', `b-${randomUUID()}@invite-action.example`);
			form.append('name', 'Only One');
			form.append('company', '');
			form.append('company', '');
			form.set('documentIds', randomUUID());
		})) as Failure;
		expect(refused).toMatchObject({ status: 400, data: { field: 'invitee' } });
		expect(await counted(staffId)).toBe(0);
	});

	it('reads the plain field a browser without JavaScript sends, and invites an address once', async () => {
		const staffId = await staffMember();
		const chip = `chip-${randomUUID()}@invite-action.example`;
		const typed = `typed-${randomUUID()}@invite-action.example`;

		const answered = (await post(staffId, undefined, (form) => {
			form.append('email', chip);
			form.append('name', '');
			form.append('company', '');
			form.set('addresses', `${chip.toUpperCase()}, ${typed}`);
			form.set('documentIds', randomUUID());
		})) as { invited: { email: string }[] };
		expect(answered.invited.map((row) => row.email)).toEqual([chip, typed]);
	});

	it('refuses a token that is another person’s, another session’s, forged or an hour old', async () => {
		const staffId = await staffMember();
		const colleague = await staffMember();

		for (const presented of [
			await token(colleague),
			await token(staffId, { session: 'another-session' }),
			await token(staffId, { issuedAt: Date.now() - 61 * 60 * 1000 }),
			'forged',
			''
		]) {
			const refused = (await invite(staffId, addresses(1), presented)) as Failure;
			expect(refused).toMatchObject({ status: 400, data: { field: 'token', message: 'expired' } });
			expect(refused.data.token).toEqual(expect.any(String));
		}
		expect(await counted(staffId)).toBe(0);
	});

	it('names a missing standard agreement, not an empty scope, for one address too', async () => {
		const { db } = await modules();
		const { defaultTemplateId, setDefaultTemplateId } =
			await import('../../src/lib/server/nda/settings');
		const before = await defaultTemplateId(db);
		const documentId = await nameableDocument('nda');
		const staffId = await staffMember();
		try {
			await setDefaultTemplateId(db, null);
			const refused = await post(staffId, undefined, (form) => {
				form.set('addresses', addresses(1));
				form.set('documentIds', documentId);
			});
			expect(refused).toMatchObject({
				status: 409,
				data: { field: 'scope', message: 'no_default' }
			});
		} finally {
			await setDefaultTemplateId(db, before);
		}
	});

	it('reports one invitation whose mail was not queued, and keeps its cost', async () => {
		const queue = await import('../../src/lib/server/mail/queue');
		const failing = vi.spyOn(queue, 'enqueueEmail').mockRejectedValue(new Error('queue down'));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { db, schema } = await modules();
		const documentId = await nameableDocument('request');
		const staffId = await staffMember();
		const email = addresses(1);
		try {
			const answer = await post(staffId, undefined, (form) => {
				form.set('addresses', email);
				form.set('documentIds', documentId);
			});
			expect(answer).toEqual({ invited: [{ email, status: 'invited', mailQueued: false }] });
			expect(await counted(staffId)).toBe(1);
			const [person] = await db
				.select({ id: schema.requester.id })
				.from(schema.requester)
				.where(eq(schema.requester.email, email));
			requesterIds.push(person!.id);
			expect(logged).toHaveBeenCalled();
		} finally {
			failing.mockRestore();
			logged.mockRestore();
		}
	});
});
