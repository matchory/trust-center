import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { accessRequest, outboundEmail } from '../../src/lib/server/db/schema';
import { awaitHydration } from './hydration';
import type { Db } from '../../src/lib/server/db';
import type { Scope } from '../../src/lib/scopes';

/**
 * The dev IdP's fixture identity for this Playwright slot — `admin0`,
 * `approver3`, and so on. Signing in revokes every other live session for that
 * staff member (`revokeAllStaffSessions`, a deliberate security property), so
 * two workers sharing one account revoke each other mid-test. `parallelIndex`
 * is bounded by the worker count and never held by two workers at once, which
 * is exactly the isolation needed. See tools/dev-idp/server.js.
 *
 * `tests/e2e/auth.spec.ts` deliberately keeps using the plain `admin` account:
 * it is the spec that exercises the login flow itself, its cases run serially
 * in one worker, and nothing else claims that identity any more.
 */
function slotAccount(role: 'admin' | 'approver' | 'contributor'): string {
	return `${role}${test.info().parallelIndex}`;
}

/**
 * Signs in through the dev IdP as a named fixture account. Lives here rather
 * than in a spec because Playwright refuses to let one test file import
 * another.
 */
export async function signInAs(page: Page, account: string, landing: RegExp = /\/admin$/) {
	await page.goto('/auth/sso/login');
	await page.getByPlaceholder('Enter any login').fill(account);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();

	const consent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await consent.isVisible().catch(() => false)) await consent.click();

	// Well past the 5s default: signing in is three cross-origin navigations
	// plus a token exchange, and the first test of a run pays the preview
	// server's cold start on top. Timing out here reads as a broken guard when
	// it is only a slow one, which is how this flaked under load before.
	//
	// The OIDC callback lands on `/admin` (auth/callback/+server.ts), and phase 3
	// put the Overview back there — phase 2 had relaxed this to admit the
	// forward to `/admin/insights` while `/admin` was a redirect (spec §9.8).
	//
	// A contributor is sent on from there to the library, so the caller names
	// where the account lands.
	await expect(page).toHaveURL(landing, { timeout: 20_000 });
}

export async function signInAsAdmin(page: Page) {
	await signInAs(page, slotAccount('admin'));
}

export async function signInAsApprover(page: Page) {
	await signInAs(page, slotAccount('approver'));
}

/** Lands on the library: `/admin` sends a contributor on there (the hook's gate). */
export async function signInAsContributor(page: Page) {
	await signInAs(page, slotAccount('contributor'), /\/admin\/library$/);
}

/**
 * Navigates to an admin page and waits for it to be interactive.
 *
 * Every admin spec goes through this rather than `page.goto`, so no spec can
 * reach a form before Svelte has claimed it — see `awaitHydration` for what
 * goes wrong when one does, and note that the failure is a test that passes
 * while writing the wrong row rather than one that fails.
 */
export async function gotoAdmin(page: Page, path: string) {
	const response = await page.goto(path);
	await awaitHydration(page);
	return response;
}

/**
 * `use:enhance` submits over fetch, so a `page.goto` fired straight after a
 * click can outrun the action. Wait for the POST to come back before asserting
 * on anything the action wrote.
 *
 * The response is not the end of a submit either. The enhanced form then
 * reloads the page's data and applies the result, and until it has, the page
 * shows what it showed before: on a versioned editor a second submit in between
 * carries the old `expectedUpdatedAt` and is refused as stale. Every enhanced
 * console form goes through `guardSubmit`, which marks the root element
 * `data-submitting` from the submit to the end of that reload, so this also
 * waits for the mark to go. It is set before the request leaves, so it cannot
 * be missed by looking after the response.
 *
 * A form outside the guard never sets the mark, and for one this returns on
 * the response. Three call sites post one: the token mint (`token-create`) and
 * the request decision (`decision-approve`) are native POSTs, and the portal's
 * agreement acceptance (`agreement-accept`) is enhanced but a portal form, which
 * the guard does not touch. Assert on what the action wrote, as a locator that
 * arrives, before acting on the page again.
 *
 * Here rather than in a spec for the same reason as `signInAs`: Playwright
 * refuses to let one test file import another, so each spec that needed this
 * was inlining its own copy.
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

/**
 * Puts a PDF on a document through the form an operator would use, and waits
 * for the upload to land.
 *
 * The caller is already on the document's page and owns the buffer: the upload
 * spec builds fixtures of a deliberate page count and size, and the screenshot
 * harness wants a plausible one. What is shared is the three-part contract this
 * form has — `file-input-{locale}`, `file-upload-{locale}`, `?/uploadFile` —
 * which was asserted from two spec files that cannot import each other, so a
 * renamed test id broke one of them silently.
 */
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

/**
 * An operator publishes an agreement, files a `request`-tier document behind a
 * group carrying it; a prospect then requests that document and verifies.
 * Leaves a pending request whose proposal names exactly that one agreement.
 *
 * It drives the real admin forms rather than inserting rows, because what the
 * cases built on it assert is that an operator can *reach* this state — and
 * every admin step goes through `gotoAdmin`, so no interaction lands before
 * hydration. Here rather than in a spec for the same reason as `signInAs`:
 * Playwright refuses to let one test file import another, and two specs need
 * this one.
 *
 * The caller signs in first, and owns the `db` handle. The verification token
 * is read out of the `outbound_email` queue rather than out of Mailpit, the way
 * `access-journey.spec.ts` already does — the mail is queued rather than sent
 * inline, so going through a mail server would buy flakiness for nothing.
 */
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
	// The console makes an agreement's and a document's address from the name
	// it is created with, so these are what those names produce.
	const agreementSlug = `vereinbarung-${stamp}`;
	const groupSlug = `pack-${stamp}`;
	const documentSlug = `doc-${stamp}`;

	// 1. An agreement, named so the approver's requirement list is readable.
	await gotoAdmin(page, '/de/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`Vereinbarung ${stamp}`);
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	const agreementUrl = page.url();
	await awaitHydration(page);

	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('agreement-name-en').fill(`Agreement ${stamp}`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	// 2. A version with a body in every enabled locale, published — nothing else
	// makes it renderable, and an unrenderable agreement cannot be required.
	await createVersion(page);
	await fillBody(page, 'de', '# Vertrag\n\nGeheimhaltung.');
	await fillBody(page, 'en', '# Agreement\n\nConfidentiality.');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await publishVersion(page);
	await gotoAdmin(page, agreementUrl);
	await expect(page.getByTestId('agreement-state-sentence')).toContainText('Fassung 1');

	// 3. A group carrying it.
	// Named, and its slug made from the name: `groupSlug` is a slug-shaped name.
	await gotoAdmin(page, '/de/admin/groups?new');
	await page.getByTestId('group-name-de').fill(groupSlug);
	await submitAndWait(page, 'group-create', '?/create');
	await page.getByTestId(`group-row-${groupSlug}`).getByRole('link').click();
	await awaitHydration(page);
	await page.getByTestId('group-agreement').selectOption({ label: `Vereinbarung ${stamp}` });
	await submitAndWait(page, 'save-bar-save', '?/save');

	// 4. A published `request`-tier document filed into that group.
	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-de').fill(`Kategorie ${stamp}`);
	await page.getByTestId('category-name-en').fill(`Category ${stamp}`);
	await submitAndWait(page, 'category-create', '?/create');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(documentSlug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${stamp}` });
	await page.getByTestId('document-tier-request').click();
	await submitAndWait(page, 'save-bar-save', '/admin/documents/new');
	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
	const documentId = page.url().split('/').pop()!;

	// Membership is edited from the document, per Phase 3a.
	await page.getByTestId(`document-group-${groupSlug}`).check();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await submitAndWait(page, 'publish-toggle', '?/setPublished');

	// 5. The prospect submits for that one document, on a domain no rule
	// matches, so the request lands in the queue rather than auto-approving.
	const email = `nda-${stamp}@nomatch-${stamp}.example`;

	// No rate-limit reset here any more: `tests/e2e/fixtures.ts` gives every
	// case its own client address, so this one submission spends nobody else's
	// five-per-hour allowance and needs nobody else's cleared. The sweep that
	// stood here spared only `request:email:%` and deleted every other spec's
	// buckets, which is what FLOOD-FLAKE was.
	await page.goto('/de/request');
	await awaitHydration(page);
	await page.fill('input[name="email"]', email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.check(`input[name="documents"][value="${documentId}"]`);
	await page.click('button[type="submit"]');
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	// Read before verifying: verification moves the address onto the requester
	// and clears `submitted_email`, so this is the only window it identifies the
	// row in.
	const [submitted] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));
	if (!submitted) throw new Error('the submission produced no request row');

	// 6. Verify by the queued magic link.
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

	// No rule matches the generated domain, so rule evaluation leaves it in the
	// queue — which is the state these cases exist to decide.
	if (request?.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${request?.status}`);
	}

	return { requestId: submitted.id, documentId, documentSlug, agreementSlug, email };
}

/**
 * Writes a body straight into the locale's hidden field.
 *
 * Since Phase 3c the visible surface is Milkdown, and `fill` refuses a hidden
 * element — so a case whose subject is the server (validation, publication,
 * persistence) writes the field the form actually posts, which is also what a
 * paste of raw Markdown or a client with the editor disabled produces. The
 * editor's own keystroke path is proven separately, in the case that types.
 */
export async function fillBody(page: Page, locale: string, markdown: string) {
	await page.getByTestId(`body-${locale}`).evaluate((node, value) => {
		const field = node as HTMLTextAreaElement;
		field.value = value;
		field.dispatchEvent(new Event('input', { bubbles: true }));
	}, markdown);
}

/**
 * Signs in, creates an agreement, adds a version, and returns the version
 * editor's URL.
 *
 * Extracted rather than copied: it is a nine-step setup that four cases in
 * `admin-agreements.spec.ts` and two in `admin-upload.spec.ts` need, and a
 * second copy is how two specs come to disagree about what a draft version is.
 * Here rather than in a spec for the same reason as `signInAs`: Playwright
 * refuses to let one test file import another.
 */
export async function draftVersion(page: Page): Promise<string> {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`draft-${Date.now()}-${randomUUID().slice(0, 8)}`);
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');

	// `submitAndWait` only waits for the POST response, not the client-side
	// redirect `use:enhance` follows after it — reading `page.url()` right after
	// would race that navigation and capture the "new" page's URL.
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);

	await createVersion(page);
	return page.url();
}

/**
 * Starts the next version from the agreement's editor, accepting the
 * confirmation the rail asks first, and waits on the new draft's own page,
 * hydrated, which is where the create lands.
 */
export async function createVersion(page: Page) {
	await openConfirm(page, 'agreement-new-version');
	await submitAndWait(page, 'agreement-new-version-confirm', '?/createVersion');
	// The redirect is a client-side navigation, and the POST's response can
	// land before the router has swapped the URL.
	await expect(page).toHaveURL(/\/versions\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
}

/**
 * Chooses a file for a draft's import, which imports it at once (the button
 * is only drawn without JavaScript), and waits for the import's answer.
 */
export async function importBody(
	page: Page,
	locale: string,
	file: { name: string; mimeType: string; buffer: Buffer }
) {
	await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().includes('?/import')
		),
		page.getByTestId(`import-file-${locale}`).setInputFiles(file)
	]);
	await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
}

/**
 * Opens a `ConfirmAction` and returns what it says will happen. Nothing has
 * happened yet: that is `{testId}-confirm`.
 */
export async function openConfirm(page: Page, testId: string): Promise<string> {
	await page.getByTestId(testId).click();
	return (await page.getByTestId(`${testId}-sentence`).innerText()).trim();
}

/**
 * Publishes the version whose page is open, once a save has settled: the
 * button waits for the saved text in every language, and asks first.
 */
export async function publishVersion(page: Page) {
	await expect(page.getByTestId('version-publish')).toBeEnabled();
	await openConfirm(page, 'version-publish');
	await submitAndWait(page, 'version-publish-confirm', '?/publish');
	await expect(page.getByTestId('version-status')).toHaveText(/In Kraft|In force/);
}

/**
 * An API client with one static secret, made through the console's own pages: a
 * row inserted by a fixture would not prove the surface that creates it.
 */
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

	// Reloaded, so the native form below is hydrated with its page.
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
