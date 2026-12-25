import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';
import { dbModules } from '../helpers/ops';

/** `setting` is one global table, so it is put back exactly as found. */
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

let staffId: string;
let saved: { key: string; value: unknown }[] = [];

beforeAll(async () => {
	const { db, schema } = await dbModules();
	saved = await db
		.select({ key: schema.setting.key, value: schema.setting.value })
		.from(schema.setting);
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	await db.delete(schema.setting);
	if (saved.length > 0) await db.insert(schema.setting).values(saved);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const page = () => import('../../src/routes/(admin)/admin/settings/access/+page.server');

async function loadedVersion(): Promise<string> {
	const { load } = await page();
	const data = (await load(fakeRequestEvent({ params: {} }) as never)) as { version: string };
	return String(data.version);
}

async function submit(
	fields: {
		responseTimeDays: string;
		refusesPersonalEmail: boolean;
		showsRestrictedAnswers?: boolean;
	},
	version?: string
) {
	const { actions } = await page();
	const form = new FormData();
	form.set('expectedVersion', version ?? (await loadedVersion()));
	form.set('grantDefaultDays', '90');
	form.set('defaultTemplateId', '');
	form.set('acceptanceScope', 'person');
	form.set('acceptanceDueDays', '14');
	form.set('responseTimeDays', fields.responseTimeDays);
	if (fields.refusesPersonalEmail) form.set('refusesPersonalEmail', 'on');
	if (fields.showsRestrictedAnswers) form.set('showsRestrictedAnswers', 'on');

	const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.default as (event: unknown) => Promise<unknown>)({ ...event, request });
}

const SET_ACTIONS = [
	'settings.access.response_time_set',
	'settings.access.personal_email_notice_set',
	'settings.access.restricted_answers_set'
] as const;

async function eventsOf(actions: readonly string[]) {
	const { db, schema } = await dbModules();
	return db
		.select({ action: schema.auditEvent.action, meta: schema.auditEvent.meta })
		.from(schema.auditEvent)
		.where(
			and(eq(schema.auditEvent.actorId, staffId), inArray(schema.auditEvent.action, [...actions]))
		)
		.orderBy(schema.auditEvent.seq);
}

const setEvents = () => eventsOf(SET_ACTIONS);

describe('access settings action', () => {
	it('records each per-setting event when its setting moves, and neither when nothing does', async () => {
		const { db, schema } = await dbModules();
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

		await submit({ responseTimeDays: '3', refusesPersonalEmail: true });
		expect(await setEvents()).toHaveLength(2);

		await submit({ responseTimeDays: '', refusesPersonalEmail: false });
		expect((await setEvents()).slice(2)).toEqual([
			{ action: 'settings.access.response_time_set', meta: { responseTimeDays: null } },
			{ action: 'settings.access.personal_email_notice_set', meta: { refusesPersonalEmail: false } }
		]);

		const answers = { responseTimeDays: '', refusesPersonalEmail: false };
		await submit({ ...answers, showsRestrictedAnswers: true });
		await submit({ ...answers, showsRestrictedAnswers: true });
		await submit(answers);
		expect((await setEvents()).slice(4)).toEqual([
			{ action: 'settings.access.restricted_answers_set', meta: { showsRestrictedAnswers: true } },
			{ action: 'settings.access.restricted_answers_set', meta: { showsRestrictedAnswers: false } }
		]);
	});

	it('refuses a save from a page opened before somebody else saved', async () => {
		const { getAccessSettings } = await import('../../src/lib/server/access/settings');
		const { db } = await dbModules();
		const opened = await loadedVersion();
		const shown = { responseTimeDays: '', refusesPersonalEmail: false };

		expect(await submit({ ...shown, showsRestrictedAnswers: true }, opened)).toEqual({
			saved: true
		});
		expect(await submit({ ...shown, responseTimeDays: '5' }, opened)).toMatchObject({
			status: 409,
			data: { field: 'expectedVersion', message: 'stale' }
		});
		expect(await getAccessSettings(db)).toMatchObject({
			showsRestrictedAnswers: true,
			responseTimeDays: null
		});

		expect(await submit(shown)).toEqual({ saved: true });
	});

	it('records nothing when nothing changed', async () => {
		const shown = { responseTimeDays: '', refusesPersonalEmail: false };
		await submit(shown);
		const saves = () => eventsOf(['settings.access.updated', ...SET_ACTIONS]);
		const before = await saves();

		expect(await submit(shown)).toEqual({ saved: true });
		expect(await saves()).toEqual(before);
	});
});
