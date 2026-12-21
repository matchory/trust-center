import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, schema, type Db } from '../../src/lib/server/db';
import { ndaTemplate, setting } from '../../src/lib/server/db/schema';
import { createTemplate } from '../../src/lib/server/nda/templates';
import { grantDefaultDaysSetting } from '../../src/lib/server/access/grants';
import {
	refusesPersonalEmailSetting,
	responseTimeSetting
} from '../../src/lib/server/access/portal-settings';
import {
	acceptanceDueDaysSetting,
	acceptanceScopeSetting,
	defaultTemplateSetting
} from '../../src/lib/server/nda/settings';
import { readSettings } from '../../src/lib/server/settings';
import { useTestConfig } from '../helpers/config';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	useTestConfig({ ACCESS_GRANT_DEFAULT_DAYS: '90', NDA_ACCEPTANCE_DUE_DAYS: '14' });
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

// Half the cases here assert on the *absence* of a key — the state a fresh
// deployment is in — and `setting` is a single global table with no per-test
// axis to scope by. `nda-grants.test.ts` leaves `nda.default_template_id`
// behind, and Vitest's sequencer does not order files alphabetically, so
// whether that row is present when this file runs is a property of file
// ordering rather than of anything this file does. That is the whole of the
// intermittency: run after nda-grants and "has no default template" fails;
// run before it, or behind a file that clears the table, and it passes.
// Establish the precondition instead of inheriting it, the same clean slate
// subscription-notify.test.ts takes for the same reason.
beforeEach(async () => {
	await db.delete(schema.setting);
});

describe('setting table', () => {
	it('round-trips a jsonb value', async () => {
		await db.insert(schema.setting).values({ key: 'branding', value: { primary: '#0b3d2e' } });

		const rows = await db.select().from(schema.setting).where(eq(schema.setting.key, 'branding'));

		expect(rows).toHaveLength(1);
		expect(rows[0]?.value).toEqual({ primary: '#0b3d2e' });
	});

	it('rejects a duplicate key', async () => {
		await db.insert(schema.setting).values({ key: 'locales', value: ['de', 'en'] });

		await expect(
			db.insert(schema.setting).values({ key: 'locales', value: ['fr'] })
		).rejects.toThrow();
	});
});

describe('nda settings', () => {
	it('defaults the acceptance scope to person', async () => {
		expect(await acceptanceScopeSetting.get(db)).toBe('person');
	});

	it('round-trips an operator-chosen scope', async () => {
		await acceptanceScopeSetting.set(db, 'domain');
		expect(await acceptanceScopeSetting.get(db)).toBe('domain');
	});

	it('falls back rather than throwing on a malformed stored value', async () => {
		// Reachable only by editing the table by hand, and a malformed value must
		// not take the decision page down with it.
		await db
			.insert(setting)
			.values({ key: acceptanceScopeSetting.key, value: 'everyone' })
			.onConflictDoUpdate({ target: setting.key, set: { value: 'everyone' } });

		expect(await acceptanceScopeSetting.get(db)).toBe('person');
	});

	it('has no default template until an operator picks one', async () => {
		expect(await defaultTemplateSetting.get(db)).toBeNull();
	});

	it('round-trips a chosen default template, and clears it back to none', async () => {
		// `null` deletes the row rather than storing a JSON null: drizzle maps a JS
		// `null` parameter to SQL NULL for any column type, which the `value` NOT
		// NULL column rejects. Regression coverage for that, not in the brief.
		const templateId = await createTemplate(db, { slug: 'settings-default-template' });

		try {
			await defaultTemplateSetting.set(db, templateId);
			expect(await defaultTemplateSetting.get(db)).toBe(templateId);

			await defaultTemplateSetting.set(db, null);
			expect(await defaultTemplateSetting.get(db)).toBeNull();
		} finally {
			await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
		}
	});

	it('round-trips the acceptance window in days', async () => {
		await acceptanceDueDaysSetting.set(db, 21);
		expect(await acceptanceDueDaysSetting.get(db)).toBe(21);
	});
});

describe('a setting with an environment default', () => {
	it('reads the environment until an operator stores a value', async () => {
		expect(await acceptanceDueDaysSetting.get(db)).toBe(14);
		expect(await grantDefaultDaysSetting.get(db)).toBe(90);

		await grantDefaultDaysSetting.set(db, 30);
		expect(await grantDefaultDaysSetting.get(db)).toBe(30);
	});

	it('refuses a value its schema refuses, before writing it', async () => {
		await expect(grantDefaultDaysSetting.set(db, 0)).rejects.toThrow();
		expect(await grantDefaultDaysSetting.get(db)).toBe(90);
	});
});

describe('several settings at once', () => {
	it('reads each as its own getter would, in the order asked', async () => {
		await acceptanceScopeSetting.set(db, 'domain');
		await db.insert(setting).values({ key: acceptanceDueDaysSetting.key, value: 'soon' });

		expect(
			await readSettings(db, [
				acceptanceDueDaysSetting,
				acceptanceScopeSetting,
				defaultTemplateSetting,
				refusesPersonalEmailSetting
			])
		).toEqual([14, 'domain', null, false]);
	});
});

describe('portal access settings', () => {
	it('default to no stated response time and no personal-email notice', async () => {
		expect(await responseTimeSetting.get(db)).toBeNull();
		expect(await refusesPersonalEmailSetting.get(db)).toBe(false);
	});

	it('round-trip a response time and clear it back to none', async () => {
		for (const days of [1, 2, 3, 5] as const) {
			await responseTimeSetting.set(db, days);
			expect(await responseTimeSetting.get(db)).toBe(days);
		}

		await responseTimeSetting.set(db, null);
		expect(await responseTimeSetting.get(db)).toBeNull();
	});

	it('round-trip the personal-email notice', async () => {
		await refusesPersonalEmailSetting.set(db, true);
		expect(await refusesPersonalEmailSetting.get(db)).toBe(true);

		await refusesPersonalEmailSetting.set(db, false);
		expect(await refusesPersonalEmailSetting.get(db)).toBe(false);
	});

	it('refuse a response time outside the offered choices', async () => {
		await expect(responseTimeSetting.set(db, 4 as never)).rejects.toThrow();
	});

	it('read a malformed stored value as the default rather than throwing', async () => {
		await db.insert(setting).values({ key: 'access.response_time_days', value: 'soon' });
		await db.insert(setting).values({ key: 'access.refuses_personal_email', value: 'yes' });

		expect(await responseTimeSetting.get(db)).toBeNull();
		expect(await refusesPersonalEmailSetting.get(db)).toBe(false);
	});
});
