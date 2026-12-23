import { expect, test } from './fixtures';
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
