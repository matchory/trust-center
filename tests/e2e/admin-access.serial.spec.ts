import {
	refusesPersonalEmail,
	responseTimeDays,
	setRefusesPersonalEmail,
	setResponseTimeDays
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
let savedResponseDays: Awaited<ReturnType<typeof responseTimeDays>>;
let savedRefuses: boolean;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	savedResponseDays = await responseTimeDays(db);
	savedRefuses = await refusesPersonalEmail(db);
});

test.afterAll(async () => {
	await setResponseTimeDays(db, savedResponseDays);
	await setRefusesPersonalEmail(db, savedRefuses);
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
