import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the sign-in page shows the identity provider and never its client secret', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/sign-in');

	// The issuer and the redirect URL are what an operator registers at the IdP.
	await expect(page.getByTestId('idp-issuer')).toHaveText(process.env.OIDC_ISSUER!);
	await expect(page.getByTestId('idp-redirect-uri')).toHaveText(
		'http://localhost:4173/auth/sso/callback'
	);
	await expect(page.getByTestId('idp-client-id')).toHaveText(process.env.OIDC_CLIENT_ID!);
	await expect(page.getByTestId('idp-role-admin')).toContainText(process.env.OIDC_ADMIN_GROUP!);

	// The marker arrives first, so the absence check below runs on a settled page.
	await expect(page.getByTestId('idp-client-secret')).toContainText('Gesetzt');
	const secret = process.env.OIDC_CLIENT_SECRET;
	expect(secret).toBeTruthy();
	expect(await page.content()).not.toContain(secret!);

	// SCIM is on for the e2e server: its panel shows, the off sentence does not.
	await expect(page.getByTestId('scim-url')).toBeVisible();
	await expect(page.getByTestId('scim-secret-create')).toBeVisible();
	await expect(page.getByTestId('scim-off')).toHaveCount(0);
});
