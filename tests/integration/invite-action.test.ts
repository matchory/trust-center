import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The invitation form's action, called as the route calls it: what it refuses
 * before `inviteRequester` is reached. Every submit here names an empty scope,
 * so one that passes those checks is answered with a scope refusal and invites
 * nobody — which is what lets this file leave no requester behind.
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

async function staffMember(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staffIds.push(id);
	return id;
}

afterAll(async () => {
	const { db, schema } = await modules();
	for (const id of staffIds) await db.delete(schema.staffUser).where(eq(schema.staffUser.id, id));
});

type Failure = { status: number; data: Record<string, unknown> };

/** Posts the form with these addresses and nothing in scope. */
async function invite(staffId: string, email: string) {
	const { actions } = await import('../../src/routes/(admin)/admin/grants/new/+page.server');
	const form = new FormData();
	form.set('email', email);
	form.set('termDays', '30');

	const event = fakeRequestEvent({
		params: {},
		locals: { locale: 'en', staff: { id: staffId } } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.default as (event: unknown) => Promise<unknown>)({ ...event, request });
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
});
