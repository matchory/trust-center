import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { outboundEmail } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { expect, test } from './fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const to = `undelivered-${randomUUID()}@acme.example`;
let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await db.delete(outboundEmail).where(eq(outboundEmail.to, to));
	await closeDb();
});

test('a mail that was given up on is listed without its link and can be sent again', async ({
	page
}) => {
	const [row] = await db
		.insert(outboundEmail)
		.values({
			to,
			template: 'request_denied',
			locale: 'en',
			payload: { url: 'https://trust.example/en/access/verify?token=not-for-staff', reason: '' },
			status: 'failed',
			attempts: 3,
			lastError: 'rejected (554 5.7.1)'
		})
		.returning({ id: outboundEmail.id });

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/attention');
	const entry = page.getByTestId(`attention-mail-${row!.id}`);
	await expect(entry).toContainText(to);
	await expect(entry).toContainText('554 5.7.1');
	expect(await page.content()).not.toContain('not-for-staff');

	await page.getByTestId(`mail-resend-${row!.id}`).click();
	await expect(page.getByTestId('mail-resent')).toBeVisible();

	const [after] = await db.select().from(outboundEmail).where(eq(outboundEmail.id, row!.id));
	expect(after!.lastError).toBeNull();
});
