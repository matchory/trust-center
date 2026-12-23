import {
	refusesPersonalEmailSetting,
	responseTimeSetting
} from '../../src/lib/server/access/portal-settings';
import { createDb, type Db } from '../../src/lib/server/db';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { expect, test } from './fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let savedResponseDays: Awaited<ReturnType<typeof responseTimeSetting.get>>;
let savedRefuses: boolean;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	savedResponseDays = await responseTimeSetting.get(db);
	savedRefuses = await refusesPersonalEmailSetting.get(db);
});

test.afterAll(async () => {
	await responseTimeSetting.set(db, savedResponseDays);
	await refusesPersonalEmailSetting.set(db, savedRefuses);
	await closeDb();
});

test('the response time and the personal-email notice persist across a reload', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/access');

	await page.getByTestId('access-response-time').selectOption('2');
	await page.getByTestId('access-refuses-personal-email').check();
	await page.getByTestId('access-save').click();
	await expect(page.getByTestId('access-saved')).toBeVisible();

	await gotoAdmin(page, '/de/admin/settings/access');
	await expect(page.getByTestId('access-response-time')).toHaveValue('2');
	await expect(page.getByTestId('access-refuses-personal-email')).toBeChecked();

	await page.getByTestId('access-response-time').selectOption('');
	await page.getByTestId('access-refuses-personal-email').uncheck();
	await page.getByTestId('access-save').click();
	await expect(page.getByTestId('access-saved')).toBeVisible();

	await gotoAdmin(page, '/de/admin/settings/access');
	await expect(page.getByTestId('access-response-time')).toHaveValue('');
	await expect(page.getByTestId('access-refuses-personal-email')).not.toBeChecked();
});
