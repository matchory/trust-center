import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The access settings action's two per-setting events. They are written only
 * when their setting moves, unlike `settings.access.updated`, which every save
 * writes. `setting` is one global table, so it is put back exactly as found.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'settings-access-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

let staffId: string;
let saved: { key: string; value: unknown }[] = [];

beforeAll(async () => {
	const { db, schema } = await modules();
	saved = await db
		.select({ key: schema.setting.key, value: schema.setting.value })
		.from(schema.setting);
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	await db.delete(schema.setting);
	if (saved.length > 0) await db.insert(schema.setting).values(saved);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function submit(fields: { responseTimeDays: string; refusesPersonalEmail: boolean }) {
	const { actions } = await import('../../src/routes/(admin)/admin/settings/access/+page.server');
	const form = new FormData();
	form.set('grantDefaultDays', '90');
	form.set('defaultTemplateId', '');
	form.set('acceptanceScope', 'person');
	form.set('acceptanceDueDays', '14');
	form.set('responseTimeDays', fields.responseTimeDays);
	if (fields.refusesPersonalEmail) form.set('refusesPersonalEmail', 'on');

	const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.default as (event: unknown) => Promise<unknown>)({ ...event, request });
}

const SET_ACTIONS = [
	'settings.access.response_time_set',
	'settings.access.personal_email_notice_set'
] as const;

/** This file's staff member's per-setting events, oldest first. */
async function setEvents() {
	const { db, schema } = await modules();
	return db
		.select({ action: schema.auditEvent.action, meta: schema.auditEvent.meta })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.actorId, staffId),
				inArray(schema.auditEvent.action, [...SET_ACTIONS])
			)
		)
		.orderBy(schema.auditEvent.seq);
}

describe('access settings action', () => {
	it('records each per-setting event when its setting moves, and neither when nothing does', async () => {
		const { db, schema } = await modules();
		await db
			.delete(schema.setting)
			.where(
				inArray(schema.setting.key, ['access.response_time_days', 'access.refuses_personal_email'])
			);

		expect(await submit({ responseTimeDays: '3', refusesPersonalEmail: true })).toEqual({
			saved: true
		});
		expect(await setEvents()).toEqual([
			{ action: 'settings.access.response_time_set', meta: { responseTimeDays: 3 } },
			{ action: 'settings.access.personal_email_notice_set', meta: { refusesPersonalEmail: true } }
		]);

		// The same values again: the save is recorded by its neighbour, not by these.
		await submit({ responseTimeDays: '3', refusesPersonalEmail: true });
		expect(await setEvents()).toHaveLength(2);

		// Cleared: an empty choice and an unticked box are values, and moves.
		await submit({ responseTimeDays: '', refusesPersonalEmail: false });
		expect((await setEvents()).slice(2)).toEqual([
			{ action: 'settings.access.response_time_set', meta: { responseTimeDays: null } },
			{ action: 'settings.access.personal_email_notice_set', meta: { refusesPersonalEmail: false } }
		]);
	});
});
