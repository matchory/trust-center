import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createStaffSession, SESSION_COOKIE } from '../../src/lib/server/auth/session';
import { createDb } from '../../src/lib/server/db';
import { staffSession, staffUser } from '../../src/lib/server/db/schema';
import { e2eOrigins } from '../setup/e2e-ports';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the sign-in page shows the identity provider and never its client secret', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/sign-in');

	await expect(page.getByTestId('idp-issuer')).toHaveText(process.env.OIDC_ISSUER!);
	await expect(page.getByTestId('idp-redirect-uri')).toHaveText(
		`${e2eOrigins().preview}/auth/sso/callback`
	);
	await expect(page.getByTestId('idp-client-id')).toHaveText(process.env.OIDC_CLIENT_ID!);
	await expect(page.getByTestId('idp-role-admin')).toContainText(process.env.OIDC_ADMIN_GROUP!);

	// The marker first, so the absence below is read from a settled page.
	await expect(page.getByTestId('idp-client-secret')).toContainText('Gesetzt');
	const secret = process.env.OIDC_CLIENT_SECRET;
	expect(secret).toBeTruthy();
	expect(await page.content()).not.toContain(secret!);

	await expect(page.getByTestId('scim-url')).toBeVisible();
	await expect(page.getByTestId('scim-secret-create')).toBeVisible();
	await expect(page.getByTestId('scim-off')).toHaveCount(0);
});

test('only the button pressed last says that it copied', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/sign-in');
	const [first, second] = [
		page.getByRole('button', { name: /^(Kopieren|Kopiert)$/ }).nth(0),
		page.getByRole('button', { name: /^(Kopieren|Kopiert)$/ }).nth(1)
	];

	await first.click();
	await expect(first).toHaveText('Kopiert');
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(process.env.OIDC_ISSUER);
	await second.click();
	await expect(second).toHaveText('Kopiert');
	await expect(first).toHaveText('Kopieren');
});

test('an admin ends a colleague’s access, and not their own', async ({ page, playwright }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const sub = `leaving-${randomUUID()}`;
	const [colleague] = await db
		.insert(staffUser)
		.values({
			oidcSub: sub,
			email: `${sub}@example.test`,
			name: 'Leaving Colleague',
			role: 'approver'
		})
		.returning({ id: staffUser.id });
	const { token } = await createStaffSession(db, { staffUserId: colleague!.id, ttlHours: 1 });
	const theirs = await playwright.request.newContext({
		baseURL: e2eOrigins().preview,
		extraHTTPHeaders: { cookie: `${SESSION_COOKIE}=${token}` }
	});
	try {
		const before = await theirs.get('/en/admin/requests', { maxRedirects: 0 });
		expect(before.status()).toBe(200);

		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin/settings/sign-in');
		const row = page.getByTestId(`signed-in-${colleague!.id}`);
		await expect(row).toContainText('Leaving Colleague');
		await page.getByTestId(`signed-in-end-${colleague!.id}`).click();
		await page.getByTestId(`signed-in-end-${colleague!.id}-confirm`).click();
		await expect(row).toHaveCount(0);

		const after = await theirs.get('/en/admin/requests', { maxRedirects: 0 });
		expect(after.status()).toBe(303);

		const [me] = await db
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.oidcSub, `admin${test.info().parallelIndex}`));
		await expect(page.getByTestId(`signed-in-${me!.id}`)).toContainText('You');
		const own = await page.request.post('/en/admin/settings/sign-in?/endAccess', {
			form: { id: me!.id },
			headers: { origin: new URL(page.url()).origin }
		});
		expect(own.status()).toBe(400);
	} finally {
		await theirs.dispose();
		await db.delete(staffSession).where(eq(staffSession.staffUserId, colleague!.id));
		await db.delete(staffUser).where(eq(staffUser.id, colleague!.id));
		await close();
	}
});
