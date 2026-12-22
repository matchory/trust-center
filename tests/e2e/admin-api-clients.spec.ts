import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { count, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { servicePrincipal, servicePrincipalCredential } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, signInAsApprover, submitAndWait } from '../helpers/admin';

/**
 * The console's page for API clients (service principals): registering one,
 * its scopes, its credentials. Admin only, in every load and every action.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
// Principals are never deleted, so the ones this file registers are disabled
// afterwards rather than left able to sign in.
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
	await page.getByTestId('api-client-create').click();

	await expect(page).toHaveURL(/\/admin\/api-clients\/[0-9a-f-]{36}$/);
	principalId = page.url().split('/').pop()!;
	created.push(principalId);
	await expect(page.getByTestId('api-client-id')).toContainText(/^tcp_/);

	// The secret is shown once, on the response to the POST itself.
	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('credential-secret-value')).toContainText(/^tcs_/);

	// Reloaded at the clean address, it is gone: the page is rendered and the
	// credential's row is there, so the absence is not just a page still loading.
	await gotoAdmin(page, `/en/admin/api-clients/${principalId}`);
	await expect(page.locator('[data-testid^="credential-row-"]')).toHaveCount(1);
	await expect(page.getByTestId('credential-secret-value')).toHaveCount(0);

	await page.getByTestId('credential-jwk').fill(publicJwk());
	await submitAndWait(page, 'credential-key-add', '?/addKey');
	await expect(page.locator('[data-testid^="credential-row-"]')).toHaveCount(2);

	// A third live credential is refused, and the refusal arrives.
	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('error-secret')).toBeVisible();
	await expect(page.getByTestId('error-secret')).toContainText(/two/i);

	// Revoking one frees a slot.
	const row = page.locator('[data-testid^="credential-row-"]').first();
	const credentialId = (await row.getAttribute('data-testid'))!.replace('credential-row-', '');
	// The first press opens a confirmation that says what revoking ends.
	await page.getByTestId(`credential-revoke-${credentialId}`).click();
	await expect(row).toContainText('Calls made with it are refused from now on');
	await submitAndWait(page, `credential-revoke-${credentialId}-confirm`, '?/revoke');
	await expect(page.getByTestId(`credential-state-${credentialId}`)).toContainText(/revoked/i);

	// An expiry in the past is refused rather than minting a dead credential.
	await page.getByTestId('credential-secret-expires').fill('2020-01-01');
	await page.getByTestId('credential-secret-add').click();
	await expect(page.getByTestId('error-expiresAt')).toBeVisible();
});

test('publishing needs its own confirmation, and disabling shows', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, `/en/admin/api-clients/${principalId}`);

	// The scopes are named in words, and what each covers is a sentence; the
	// confirmation for publishing appears only with its scope.
	await expect(page.getByTestId('api-client-scope-summary-content:read')).toHaveText(
		/^Reads .*Controls.*\.$/
	);
	await expect(page.getByTestId('api-client-strong-confirm')).toBeHidden();
	await page.getByTestId('api-client-scope-content:publish').check();
	await expect(page.getByTestId('api-client-strong-confirm')).toBeVisible();
	await submitAndWait(page, 'api-client-save', '?/update');
	await expect(page.getByTestId('error-scopes')).toBeVisible();

	await page.getByTestId('api-client-strong-confirm').check();
	await submitAndWait(page, 'api-client-save', '?/update');
	await expect(page.getByTestId('api-client-saved')).toBeVisible();

	// Once held, the scope is kept without asking again for what changed
	// nothing about it.
	await page.getByTestId('api-client-description').fill('Nightly sync');
	await submitAndWait(page, 'api-client-save', '?/update');
	await expect(page.getByTestId('api-client-saved')).toBeVisible();

	// Unsaved edits in the details form survive another form's submit, which
	// reloads the page's data: the typed name and a ticked scope stay.
	await page.getByTestId('api-client-name').fill('Typed, not saved');
	await page.getByTestId('api-client-scope-activity:read').check();
	await submitAndWait(page, 'api-client-toggle-disabled', '?/setDisabled');
	await expect(page.getByTestId('api-client-state')).toContainText(/disabled/i);
	await expect(page.getByTestId('api-client-toggle-disabled')).toBeVisible();
	await expect(page.getByTestId('api-client-name')).toHaveValue('Typed, not saved');
	await expect(page.getByTestId('api-client-scope-activity:read')).toBeChecked();
	await expect(page.getByTestId('credential-secret-add')).toHaveCount(0);

	// A form from a tab opened before the client was disabled: refused as
	// disabled, never answered 404 for a client that exists.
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
