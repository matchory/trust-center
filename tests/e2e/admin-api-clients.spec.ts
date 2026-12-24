import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { count, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { servicePrincipal, servicePrincipalCredential } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, signInAsApprover, submitAndWait } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
// Principals are never deleted, so these are disabled afterwards.
const created: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	if (created.length > 0) {
		await db
			.update(servicePrincipal)
			.set({ disabledAt: new Date() })
			.where(inArray(servicePrincipal.id, created));
	}
	await closeDb();
});

const publicJwk = () =>
	JSON.stringify(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }));

let principalId: string;

test('an admin registers a client, adds credentials within the limit and revokes one', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/api-clients/new');
	await page.getByTestId('api-client-name').fill(`ci-${randomUUID().slice(0, 8)}`);
	await page.getByTestId('api-client-scope-content:read').check();
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/api-clients\/[0-9a-f-]{36}\?add=credential$/);
	const path = new URL(page.url()).pathname;
	principalId = path.split('/').pop()!;
	created.push(principalId);
	await expect(page.getByTestId('api-client-id')).toContainText(/^tcp_/);
	await expect(page.getByTestId('credential-kind-secret')).toBeChecked();
	await expect(page.getByTestId('credential-jwk')).toBeHidden();

	await page.getByTestId('credential-kind-bearer').check();
	await page.getByTestId('credential-secret-expires-on').check();
	await page.getByTestId('credential-secret-expires').fill('2020-01-01');
	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('error-expiresAt')).toBeVisible();
	await expect(page.getByTestId('credential-kind-bearer')).toBeChecked();
	await expect(page.getByTestId('credential-secret-expires')).toHaveValue('2020-01-01');

	await page.getByTestId('credential-kind-secret').check();
	await page.getByTestId('credential-secret-expires-on').uncheck();
	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('credential-secret-value')).toContainText(/^tcs_/);

	await gotoAdmin(page, path);
	await expect(page.locator('[data-testid^="credential-row-"]')).toHaveCount(1);
	await expect(page.locator('[data-testid^="credential-row-"]')).toContainText('Never expires');
	await expect(page.getByTestId('credential-secret-value')).toHaveCount(0);

	await page.getByTestId('credential-add').click();
	await page.getByTestId('credential-kind-key').check();
	await expect(page.getByTestId('credential-secret-add')).toBeHidden();
	await page.getByTestId('credential-jwk').fill('{}');
	await submitAndWait(page, 'credential-key-add', '?/addKey');
	await expect(page.getByTestId('error-jwk')).toBeVisible();
	await expect(page.getByTestId('credential-kind-key')).toBeChecked();
	await page.getByTestId('credential-jwk').fill(publicJwk());
	await submitAndWait(page, 'credential-key-add', '?/addKey');
	await expect(page.locator('[data-testid^="credential-row-"]')).toHaveCount(2);

	await expect(page.getByTestId('credential-blocked')).toContainText(/two/i);
	await expect(page.getByTestId('credential-add')).toBeDisabled();
	await expect(page.getByTestId('credential-add-panel')).toHaveCount(0);

	const row = page.locator('[data-testid^="credential-row-"]').first();
	const credentialId = (await row.getAttribute('data-testid'))!.replace('credential-row-', '');
	await page.getByTestId(`credential-revoke-${credentialId}`).click();
	await expect(row).toContainText('Calls made with it are refused from now on');
	await submitAndWait(page, `credential-revoke-${credentialId}-confirm`, '?/revoke');
	await page.getByTestId('credentials-past').locator('summary').click();
	await expect(page.getByTestId(`credential-state-${credentialId}`)).toBeVisible();
	await expect(page.getByTestId(`credential-state-${credentialId}`)).toContainText(/revoked/i);
	await expect(page.getByTestId('credential-add')).toBeEnabled();
});

test('publishing needs its own confirmation, and disabling shows', async ({ page }) => {
	await signInAsAdmin(page);
	const path = `/en/admin/api-clients/${principalId}`;
	await gotoAdmin(page, path);
	await expect(page.getByTestId('api-client-scope-summary-content:read')).toHaveText(
		/^Reads .*Controls.*\.$/
	);

	await page.getByTestId('api-client-edit').click();
	await expect(page).toHaveURL(/\/edit$/);
	await expect(page.getByTestId('api-client-strong-confirm')).toBeHidden();
	await page.getByTestId('api-client-scope-content:publish').check();
	await expect(page.getByTestId('api-client-strong-confirm')).toBeVisible();
	await submitAndWait(page, 'save-bar-save', '?/update');
	await expect(page.getByTestId('error-scopes')).toBeVisible();
	await expect(page.getByTestId('api-client-scope-content:publish')).toBeChecked();

	await page.getByTestId('api-client-strong-confirm').check();
	await submitAndWait(page, 'save-bar-save', '?/update');
	await expect(page.getByTestId('api-client-access')).toContainText('Publish without confirmation');

	await gotoAdmin(page, `${path}/edit`);
	await expect(page.getByTestId('api-client-scope-content:publish')).toBeChecked();
	await expect(page.getByTestId('api-client-strong-confirm')).toBeHidden();
	await page.getByTestId('api-client-description').fill('Nightly sync');
	await submitAndWait(page, 'save-bar-save', '?/update');
	await expect(page.getByText('Nightly sync')).toBeVisible();

	await page.getByTestId('api-client-disable').click();
	await submitAndWait(page, 'api-client-disable-confirm', '?/setDisabled');
	await expect(page.getByTestId('api-client-state')).toContainText(/disabled/i);
	await expect(page.getByTestId('api-client-enable')).toBeVisible();
	await expect(page.getByTestId('credential-add')).toBeDisabled();
	await expect(page.getByTestId('credential-blocked')).toContainText(/disabled/i);

	const [counted] = await db
		.select({ before: count() })
		.from(servicePrincipalCredential)
		.where(eq(servicePrincipalCredential.principalId, principalId));
	const stale = await page.request.post(`/en/admin/api-clients/${principalId}?/addSecret`, {
		form: {},
		headers: { origin: new URL(page.url()).origin, accept: 'text/html' }
	});
	expect(stale.status()).toBe(409);
	const [recounted] = await db
		.select({ after: count() })
		.from(servicePrincipalCredential)
		.where(eq(servicePrincipalCredential.principalId, principalId));
	expect(recounted!.after).toBe(counted!.before);

	await gotoAdmin(page, '/en/admin/api-clients');
	await expect(page.getByTestId(`api-client-state-${principalId}`)).toContainText(/disabled/i);
});

test('an approver is refused the page and the actions', async ({ page }) => {
	await signInAsApprover(page);
	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-api-clients')).toHaveCount(0);

	const response = await gotoAdmin(page, '/en/admin/api-clients');
	expect(response?.status()).toBe(403);

	const [counted] = await db
		.select({ before: count() })
		.from(servicePrincipalCredential)
		.where(eq(servicePrincipalCredential.principalId, principalId));
	const post = await page.request.post(`/en/admin/api-clients/${principalId}?/addSecret`, {
		form: {},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(post.status()).toBe(403);
	const [recounted] = await db
		.select({ after: count() })
		.from(servicePrincipalCredential)
		.where(eq(servicePrincipalCredential.principalId, principalId));
	expect(recounted!.after).toBe(counted!.before);
});
