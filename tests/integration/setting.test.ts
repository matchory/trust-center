import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, schema, type Db } from '../../src/lib/server/db';
import { ndaTemplate, setting } from '../../src/lib/server/db/schema';
import { createTemplate } from '../../src/lib/server/nda/templates';
import {
	refusesPersonalEmail,
	responseTimeDays,
	setRefusesPersonalEmail,
	setResponseTimeDays
} from '../../src/lib/server/access/portal-settings';
import {
	ACCEPTANCE_SCOPE_SETTING_KEY,
	acceptanceDueDays,
	acceptanceScope,
	defaultTemplateId,
	setAcceptanceDueDays,
	setAcceptanceScope,
	setDefaultTemplateId
} from '../../src/lib/server/nda/settings';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

// Other files leave rows in this global table, and half the cases assert an absent key.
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
		expect(await acceptanceScope(db)).toBe('person');
	});

	it('round-trips an operator-chosen scope', async () => {
		await setAcceptanceScope(db, 'domain');
		expect(await acceptanceScope(db)).toBe('domain');
	});

	it('falls back rather than throwing on a malformed stored value', async () => {
		await db
			.insert(setting)
			.values({ key: ACCEPTANCE_SCOPE_SETTING_KEY, value: 'everyone' })
			.onConflictDoUpdate({ target: setting.key, set: { value: 'everyone' } });

		expect(await acceptanceScope(db)).toBe('person');
	});

	it('has no default template until an operator picks one', async () => {
		expect(await defaultTemplateId(db)).toBeNull();
	});

	it('round-trips a chosen default template, and clears it back to none', async () => {
		// Drizzle maps `null` to SQL NULL, which the column rejects, so it deletes the row.
		const templateId = await createTemplate(db, { slug: 'settings-default-template' });

		try {
			await setDefaultTemplateId(db, templateId);
			expect(await defaultTemplateId(db)).toBe(templateId);

			await setDefaultTemplateId(db, null);
			expect(await defaultTemplateId(db)).toBeNull();
		} finally {
			await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
		}
	});

	it('round-trips the acceptance window in days', async () => {
		await setAcceptanceDueDays(db, 21);
		expect(await acceptanceDueDays(db, 14)).toBe(21);
	});
});

describe('portal access settings', () => {
	it('default to no stated response time and no personal-email notice', async () => {
		expect(await responseTimeDays(db)).toBeNull();
		expect(await refusesPersonalEmail(db)).toBe(false);
	});

	it('round-trip a response time and clear it back to none', async () => {
		for (const days of [1, 2, 3, 5] as const) {
			await setResponseTimeDays(db, days);
			expect(await responseTimeDays(db)).toBe(days);
		}

		await setResponseTimeDays(db, null);
		expect(await responseTimeDays(db)).toBeNull();
	});

	it('round-trip the personal-email notice', async () => {
		await setRefusesPersonalEmail(db, true);
		expect(await refusesPersonalEmail(db)).toBe(true);

		await setRefusesPersonalEmail(db, false);
		expect(await refusesPersonalEmail(db)).toBe(false);
	});

	it('refuse a response time outside the offered choices', async () => {
		await expect(setResponseTimeDays(db, 4 as never)).rejects.toThrow();
	});

	it('read a malformed stored value as the default rather than throwing', async () => {
		await db.insert(setting).values({ key: 'access.response_time_days', value: 'soon' });
		await db.insert(setting).values({ key: 'access.refuses_personal_email', value: 'yes' });

		expect(await responseTimeDays(db)).toBeNull();
		expect(await refusesPersonalEmail(db)).toBe(false);
	});
});
