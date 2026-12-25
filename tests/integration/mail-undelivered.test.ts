import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { outboundEmail as OutboundEmail } from '../../src/lib/server/db/schema';
import { dbModules } from '../helpers/ops';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

let staffId: string;
const ids: string[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'mail-undelivered-'))
	});
	staffId = await seedStaff((await dbModules()).db);
});

afterEach(async () => {
	const { db, schema } = await dbModules();
	for (const id of ids.splice(0)) {
		await db.delete(schema.outboundEmail).where(eq(schema.outboundEmail.id, id));
	}
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function mail(seed: Partial<typeof OutboundEmail.$inferInsert> = {}): Promise<string> {
	const { db, schema } = await dbModules();
	const [row] = await db
		.insert(schema.outboundEmail)
		.values({
			to: `lost-${randomUUID()}@acme.example`,
			template: 'request_denied',
			locale: 'en',
			payload: { url: 'https://trust.example.com/en/access/verify?token=secret-token' },
			status: 'failed',
			attempts: 3,
			lastError: 'timeout',
			...seed
		})
		.returning({ id: schema.outboundEmail.id });
	ids.push(row!.id);
	return row!.id;
}

const undelivered = () => import('../../src/lib/server/mail/undelivered');

async function listed(id: string) {
	const { db } = await dbModules();
	return (await (await undelivered()).listUndelivered(db)).find((row) => row.id === id);
}

async function resend(id: string): Promise<unknown> {
	const { actions } = await import('../../src/routes/(admin)/admin/attention/+page.server');
	const form = new FormData();
	form.set('id', id);
	const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.resend as (event: unknown) => Promise<unknown>)({ ...event, request });
}

describe('listUndelivered', () => {
	it('lists a mail that was given up on, with the reason and without its content', async () => {
		const id = await mail({ lastError: 'rejected (554 5.7.1)' });
		const row = await listed(id);

		expect(row).toMatchObject({
			state: 'failed',
			reason: 'rejected',
			codes: '554 5.7.1',
			resendable: true
		});
		expect(JSON.stringify(row)).not.toContain('secret-token');
	});

	it('lists a mail that keeps failing, once it has done so for a while', async () => {
		const early = await mail({ status: 'pending', attempts: 2, nextAttemptAt: far() });
		const late = await mail({ status: 'pending', attempts: 5, nextAttemptAt: far() });

		expect(await listed(early)).toBeUndefined();
		expect(await listed(late)).toMatchObject({ state: 'retrying', resendable: false });
	});

	it('counts what it lists', async () => {
		const { db } = await dbModules();
		const { countUndelivered } = await undelivered();
		const before = await countUndelivered(db);
		await mail();
		await mail({ status: 'pending', attempts: 9, nextAttemptAt: far() });

		expect(await countUndelivered(db)).toEqual({
			failed: before.failed + 1,
			retrying: before.retrying + 1
		});
	});

	it.each([
		['withdrawn before it was tried', { lastError: null, attempts: 0 }],
		['stopped by a purge', { lastError: 'requester purged', to: '', payload: {} }],
		['given up on over a week ago', { nextAttemptAt: new Date(Date.now() - 8 * 86_400_000) }],
		[
			'a confirmation to a mistyped address',
			{ template: 'verify_request', lastError: 'recipient_rejected (550)' }
		]
	])('leaves out a mail %s', async (_, seed) => {
		expect(await listed(await mail(seed))).toBeUndefined();
	});
});

it('the gauge reports the mail given up on', async () => {
	const { db } = await dbModules();
	const { readLostMail } = await import('../../src/lib/server/telemetry/provider');
	const before = await readLostMail();
	await mail();
	await mail({ status: 'pending', attempts: 9, nextAttemptAt: far() });

	expect(await readLostMail()).toBe(before + 1);
	expect((await (await undelivered()).countUndelivered(db)).failed).toBe(before + 1);
});

describe('sending a mail again', () => {
	it('queues it from the start and records who did', async () => {
		const { db, schema } = await dbModules();
		const id = await mail();

		expect(await resend(id)).toEqual({ resent: true });

		const [row] = await db
			.select()
			.from(schema.outboundEmail)
			.where(eq(schema.outboundEmail.id, id));
		expect(row).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(and(eq(schema.auditEvent.subjectId, id), eq(schema.auditEvent.action, 'mail.resent')));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorId: staffId,
			subjectType: 'mail',
			meta: { template: 'request_denied' }
		});

		// Left pending, a second submit finds nothing to send again.
		await expect(resend(id)).rejects.toMatchObject({ status: 404 });
	});

	it.each([
		['whose link has expired', { template: 'sign_in' }],
		['that is a question', { template: 'request_question' }],
		['whose content is gone', { payload: {} }],
		['whose day has passed', { payload: { expiresAt: '2020-01-01' } }],
		['about access the person no longer holds', { template: 'request_approved' }],
		['to somebody who unsubscribed', { template: 'subscription_notice' }],
		['whose person is erased', { to: '', payload: {} }],
		['that was sent', { status: 'sent', lastError: null }]
	])('is refused for one %s', async (_, seed) => {
		const id = await mail(seed);
		expect((await listed(id))?.resendable ?? false).toBe(false);
		await expect(resend(id)).rejects.toMatchObject({ status: 404 });
	});

	it('answers 404 for an id that is none', async () => {
		await expect(resend('nope')).rejects.toMatchObject({ status: 404 });
	});
});

/** So that no other file's drain claims it. */
function far(): Date {
	return new Date(Date.now() + 365 * 86_400_000);
}
