import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { accessRequest, outboundEmail } from '../../src/lib/server/db/schema';
import { awaitHydration } from './hydration';
import type { Db } from '../../src/lib/server/db';
import type { Scope } from '../../src/lib/scopes';

/**
 * One account per worker slot: signing in revokes the person's other sessions, so workers sharing
 * one would sign each other out.
 */
function slotAccount(role: 'admin' | 'approver' | 'contributor'): string {
	return `${role}${test.info().parallelIndex}`;
}

export async function signInAs(page: Page, account: string, landing: RegExp = /\/admin$/) {
	await page.goto('/auth/sso/login');
	await page.getByPlaceholder('Enter any login').fill(account);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();

	const consent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await consent.isVisible().catch(() => false)) await consent.click();

	// Three cross-origin navigations and a token exchange, possibly on a cold server.
	await expect(page).toHaveURL(landing, { timeout: 20_000 });
}

export async function signInAsAdmin(page: Page) {
	await signInAs(page, slotAccount('admin'));
}

export async function signInAsApprover(page: Page) {
	await signInAs(page, slotAccount('approver'));
}

export async function signInAsContributor(page: Page) {
	await signInAs(page, slotAccount('contributor'), /\/admin\/library$/);
}

export async function gotoAdmin(page: Page, path: string) {
	const response = await page.goto(path);
	await awaitHydration(page);
	return response;
}

/**
 * Waits for the POST, then for `data-submitting` to clear: until the enhanced form has reloaded its
 * data, a second submit carries the old `expectedUpdatedAt` and is refused as stale.
 */
export async function submitAndWait(page: Page, testId: string, action: string) {
	await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().includes(action)
		),
		page.getByTestId(testId).click()
	]);
	await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
}

export async function uploadFile(
	page: Page,
	locale: string,
	file: { name: string; buffer: Buffer }
) {
	await page.getByTestId(`file-input-${locale}`).setInputFiles({
		name: file.name,
		mimeType: 'application/pdf',
		buffer: file.buffer
	});
	await submitAndWait(page, `file-upload-${locale}`, '?/uploadFile');
}

export async function seedRequestForAgreement(
	page: Page,
	db: Db
): Promise<{
	requestId: string;
	documentId: string;
	documentSlug: string;
	agreementSlug: string;
	email: string;
}> {
	const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
	const agreementSlug = `vereinbarung-${stamp}`;
	const groupSlug = `pack-${stamp}`;
	const documentSlug = `doc-${stamp}`;

	await gotoAdmin(page, '/de/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`Vereinbarung ${stamp}`);
	await submitAndWait(page, 'agreement-create', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	const agreementUrl = page.url();

	await page.getByTestId('agreement-name-en').fill(`Agreement ${stamp}`);
	await submitAndWait(page, 'agreement-save-translations', '?/saveTranslations');

	await submitAndWait(page, 'agreement-new-version', '?/createVersion');
	await page.getByTestId('version-1').click();
	await fillBody(page, 'de', '# Vertrag\n\nGeheimhaltung.');
	await fillBody(page, 'en', '# Agreement\n\nConfidentiality.');
	await submitAndWait(page, 'version-save', '?/saveBody');
	await submitAndWait(page, 'version-publish', '?/publish');
	await gotoAdmin(page, agreementUrl);
	await expect(page.getByTestId('agreement-effective-version')).toHaveText(/1/);

	await gotoAdmin(page, '/de/admin/groups');
	await page.getByTestId('group-slug').fill(groupSlug);
	await submitAndWait(page, 'group-create', '?/create');
	await page.getByTestId(`group-row-${groupSlug}`).getByRole('link').click();
	await awaitHydration(page);
	await page.getByTestId('group-agreement').selectOption({ label: `Vereinbarung ${stamp}` });
	await submitAndWait(page, 'group-save-meta', '?/saveMeta');

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-de').fill(`Kategorie ${stamp}`);
	await page.getByTestId('category-name-en').fill(`Category ${stamp}`);
	await submitAndWait(page, 'category-create', '?/create');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(documentSlug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${stamp}` });
	await page.getByTestId('document-tier').selectOption('request');
	await submitAndWait(page, 'document-create', '/admin/documents/new');
	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
	const documentId = page.url().split('/').pop()!;

	await page.getByTestId(`document-group-${groupSlug}`).check();
	await submitAndWait(page, 'document-save', '?/saveMeta');
	await submitAndWait(page, 'document-publish', '?/setStatus');

	const email = `nda-${stamp}@nomatch-${stamp}.example`;

	await page.goto('/de/request');
	await awaitHydration(page);
	await page.fill('input[name="email"]', email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.check(`input[name="documents"][value="${documentId}"]`);
	await page.click('button[type="submit"]');
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	// Read before verifying: verification clears `submitted_email`.
	const [submitted] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));
	if (!submitted) throw new Error('the submission produced no request row');

	const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	if (!token) throw new Error('no verification token was queued');

	await page.goto(`/de/access/verify?token=${encodeURIComponent(token)}`);
	await awaitHydration(page);
	await page.getByTestId('verify-confirm').click();
	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);

	const [request] = await db
		.select({ status: accessRequest.status })
		.from(accessRequest)
		.where(eq(accessRequest.id, submitted.id));

	if (request?.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${request?.status}`);
	}

	return { requestId: submitted.id, documentId, documentSlug, agreementSlug, email };
}

/** The editor's hidden field is written directly, since `fill` refuses a hidden element. */
export async function fillBody(page: Page, locale: string, markdown: string) {
	await page.getByTestId(`body-${locale}`).evaluate((node, value) => {
		const field = node as HTMLTextAreaElement;
		field.value = value;
		field.dispatchEvent(new Event('input', { bubbles: true }));
	}, markdown);
}

export async function draftVersion(page: Page): Promise<string> {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`draft-${Date.now()}-${randomUUID().slice(0, 8)}`);
	await submitAndWait(page, 'agreement-create', '/admin/agreements/new');

	// The redirect follows the POST response, so reading `page.url()` at once would race it.
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);

	await submitAndWait(page, 'agreement-new-version', '?/createVersion');
	await page.getByTestId('version-1').click();

	// `networkidle` can be satisfied before the router has swapped the URL.
	await expect(page).toHaveURL(/\/versions\/[0-9a-f-]{36}$/);
	await awaitHydration(page);

	return page.url();
}

export async function createApiClientViaAdmin(
	page: Page,
	scopes: Scope[],
	options: { labelKeys?: string[]; expiresAt?: string; locale?: string } = {}
): Promise<{ token: string; name: string; path: string }> {
	await gotoAdmin(page, `/${options.locale ?? 'de'}/admin/api-clients/new`);

	const name = `e2e-${randomUUID().slice(0, 8)}`;
	await page.getByTestId('api-client-name').fill(name);
	for (const scope of scopes) await page.getByTestId(`api-client-scope-${scope}`).check();
	for (const key of options.labelKeys ?? []) {
		await page.getByTestId(`api-client-label-${key}`).check();
	}
	await page.getByTestId('api-client-create').click();
	await expect(page.getByTestId('api-client-id')).toBeVisible();
	const path = new URL(page.url()).pathname;

	await gotoAdmin(page, path);
	await page.getByTestId('credential-kind-bearer').check();
	if (options.expiresAt) {
		await page.getByTestId('credential-secret-expires').fill(options.expiresAt);
	}
	await submitAndWait(page, 'credential-secret-add', path);

	const token = (await page.getByTestId('credential-secret-value').innerText()).trim();
	expect(token).toMatch(/^tcb_[A-Za-z0-9_-]{43}$/);

	return { token, name, path };
}

/** Returns what the question says; nothing has happened until `{testId}-confirm`. */
export async function openConfirm(page: Page, testId: string): Promise<string> {
	await page.getByTestId(testId).click();
	return (await page.getByTestId(`${testId}-sentence`).innerText()).trim();
}
