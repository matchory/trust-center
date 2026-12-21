import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedGrant, seedRequester, seedStaff } from '../setup/fixtures';

/**
 * The invitation form's action, called as the route calls it: what it refuses
 * before `inviteRequester` is reached. Every submit here names a document
 * that does not exist, so one that passes those checks is refused, address by
 * address, for its scope and invites nobody — which is what lets this file
 * leave no requester behind. A count the limit has to start from is written
 * into its row (`charge`) rather than earned by inviting.
 */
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

async function staffMember(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staffIds.push(id);
	return id;
}

afterAll(async () => {
	const { db, schema } = await modules();
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	for (const id of requesterIds) {
		await db.delete(schema.accessGrant).where(eq(schema.accessGrant.requesterId, id));
		await db.delete(schema.requester).where(eq(schema.requester.id, id));
	}
	for (const id of staffIds) {
		await db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, rateLimitKey('invite', id)));
		await db.delete(schema.staffUser).where(eq(schema.staffUser.id, id));
	}
});

type Failure = { status: number; data: Record<string, unknown> };

/** The staff session's cookie, which the form's token is keyed by. */
const SESSION = 'session-of-the-invite-action-test';

/** A token as the page mints one for this staff member's form. */
async function token(staffId: string, options: { session?: string; issuedAt?: number } = {}) {
	const { mintInviteToken } = await import('../../src/lib/server/admin/invite-token');
	return mintInviteToken(options.session ?? SESSION, staffId, options.issuedAt);
}

/**
 * Posts the form with these addresses, one chip per line as the address field
 * posts them (an `email`, `name` and `company` each), and, unless `empty`, a
 * scope naming a document that does not exist: past every form-level check,
 * refused per address.
 */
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

/** Posts the form with whatever `fill` puts in it besides the term and the token. */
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

/** How many addresses the hourly limit has counted for this staff member. */
async function counted(staffId: string): Promise<number> {
	const { db, schema } = await modules();
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const [row] = await db
		.select({ count: schema.rateLimit.count })
		.from(schema.rateLimit)
		.where(eq(schema.rateLimit.key, rateLimitKey('invite', staffId)));
	return row?.count ?? 0;
}

/** Sets the hourly count, as earlier invitations this hour would have left it. */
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

		// One that passes is refused for its scope, so the two fields tell the
		// address check apart from everything after it.
		const fine = (await invite(staffId, addresses(1))) as Failure;
		expect(fine).toMatchObject({ status: 400, data: { field: 'scope' } });
	});

	it('limits how many addresses one staff member invites in an hour', async () => {
		const { MAX_INVITES_PER_HOUR } = await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 1);

		// Counted in addresses, not in submits: two do not fit where one does.
		const refused = (await invite(staffId, addresses(2))) as Failure;
		expect(refused).toMatchObject({
			status: 429,
			data: { field: 'email', message: 'throttled', remaining: 1 }
		});
		const one = (await invite(staffId, addresses(1))) as Failure;
		expect(one).toMatchObject({ status: 400, data: { field: 'scope' } });

		// A colleague's invitations are their own.
		const colleague = (await invite(await staffMember(), addresses(2))) as { invited: unknown[] };
		expect(colleague.invited).toHaveLength(2);
	});

	it('does not count a submit it refuses for the hourly limit', async () => {
		const { MAX_INVITES_PER_HOUR, MAX_BULK_INVITES } =
			await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 10);

		// A full paste does not fit; the answer says how many still do, and the
		// count is where it was.
		const refused = (await invite(staffId, addresses(MAX_BULK_INVITES))) as Failure;
		expect(refused).toMatchObject({
			status: 429,
			data: { field: 'email', message: 'throttled', remaining: 10 }
		});
		expect(await counted(staffId)).toBe(MAX_INVITES_PER_HOUR - 10);

		// So the ten that remain can still be sent.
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

		// Three addresses, two counted: they fit only because the held one is not.
		const answered = (await invite(staffId, `${held}\n${addresses(2)}`)) as {
			invited: { status: string }[];
		};
		expect(answered.invited.map((row) => row.status)).toEqual(['skipped', 'refused', 'refused']);
	});

	it('gives back what it counted for an address it then refused', async () => {
		const { MAX_INVITES_PER_HOUR } = await import('../../src/lib/admin/invite-addresses');
		const staffId = await staffMember();
		await charge(staffId, MAX_INVITES_PER_HOUR - 2);

		// Both refused for their scope, so nothing was sent and nothing is owed:
		// the same two fit again.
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

		// The same form, corrected, is not "already sent".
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

		// The answer carries a form that can be sent, for a person who means to.
		const next = String(again.data.token);
		expect(next).not.toBe(once);
		const resent = (await invite(staffId, addresses(2), next)) as { invited: unknown[] };
		expect(resent.invited).toHaveLength(2);
	});

	it('spends the token of a single invitation too', async () => {
		const staffId = await staffMember();
		const once = await token(staffId);

		// The single path is refused for its empty scope after the token is spent,
		// and the refusal hands the form a fresh one.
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

		// The chips stop at the limit; a browser without JavaScript does not.
		const refused = (await post(staffId, undefined, (form) => {
			form.set('addresses', addresses(MAX_BULK_INVITES + 1).replaceAll('\n', ', '));
			form.set('documentIds', randomUUID());
		})) as Failure;
		expect(refused).toMatchObject({ status: 400, data: { field: 'email', message: 'too_many' } });
		expect(await counted(staffId)).toBe(0);
	});

	it('refuses chips whose names or companies do not line up with their addresses', async () => {
		const staffId = await staffMember();

		// Two addresses and one name: whose it is cannot be told, so nobody is
		// invited under a name that may be someone else's.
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

		// The chip's address typed again in the plain field, in capitals, is the
		// same person: two outcomes, not three.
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
});
