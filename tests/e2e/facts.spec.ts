import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, outboundEmail } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { awaitHydration } from '../helpers/hydration';
import type { ApiCapability } from '../../src/lib/api-types';

// The suite's own disposable database (tests/setup/e2e-db.ts), shared by every
// spec file for the whole run.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

/**
 * The only way a token comes into existence — see `api.spec.ts`'s copy of this
 * for why it drives the real form rather than a fixture insert. Duplicated
 * rather than imported: Playwright refuses to let one spec file import
 * another, and this file additionally needs to check label checkboxes the
 * activity-only mint never exercises.
 */
async function mintTokenViaAdmin(
	page: Page,
	capabilities: ApiCapability[],
	labelKeys: string[] = []
): Promise<string> {
	await gotoAdmin(page, '/de/admin/tokens/new');

	await page.getByTestId('token-name').fill(`e2e-${randomUUID().slice(0, 8)}`);
	for (const capability of capabilities) {
		await page.getByTestId(`token-capability-${capability}`).check();
	}
	for (const key of labelKeys) {
		await page.getByTestId(`token-label-${key}`).check();
	}
	// `/admin/tokens`, not `/admin/tokens/new`: the form posts to the *list*
	// route's `mint` (spec §9.7), so the response carrying the secret comes back
	// from `/de/admin/tokens?/mint`. Every id above is unchanged — the move was
	// always going to alter the URL and nothing else. `api.spec.ts` carries the
	// same line for the same reason; the duplication is the one this file's own
	// header explains.
	await submitAndWait(page, 'token-create', '/admin/tokens');

	const token = (await page.getByTestId('token-value').innerText()).trim();
	expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);

	return token;
}

/**
 * An operator creates a label through `/admin/labels` and returns its key. The
 * key is what both the rule form's label picker and the token form's label
 * checkboxes are addressed by (their option text and test id respectively), so
 * nothing here needs the label's uuid.
 */
async function createLabelViaAdmin(page: Page, key: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');
}

/**
 * A requester at `domain` asks for everything available and verifies by the
 * queued magic link, returning the request's final status. Modelled on
 * `seedRequestForAgreement` in `tests/helpers/admin.ts`, which cannot be
 * imported here for the same reason `mintTokenViaAdmin` cannot: it seeds a
 * request against an *unmatched* domain by design, and this file needs the
 * opposite — a domain a rule is written for.
 */
async function requestAndVerify(page: Page, domain: string): Promise<string | undefined> {
	const email = `e2e-${randomUUID().slice(0, 8)}@${domain}`;

	await page.goto('/de/request');
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	// "Everything" stands where the `request` tier's own checkbox did. The
	// rule under test confers no tier, so `verify.ts` intersects the request's
	// tiers with an empty set and the outcome turns on the label alone.
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();
	await expect(page.getByTestId('request-submitted')).toBeVisible();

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
	await expect(page).toHaveURL(/\/de\/access$/);

	const [request] = await db
		.select({ status: accessRequest.status })
		.from(accessRequest)
		.where(eq(accessRequest.id, submitted.id));

	return request?.status;
}

test('a labelled domain auto-approves, and the same domain without the label does not', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	// A bare domain, used identically as the rule's pattern and the fact's
	// pattern (spec §12.1's trap): a wildcard on one side and a bare domain on
	// the other never match each other, so there is nothing to gain from one
	// here and a real way to sink the test by picking it.
	const domain = `${stamp}.example`;
	const labelKey = `crm-${stamp}`;

	// 1. An operator creates the label.
	await createLabelViaAdmin(page, labelKey);

	// 2. An operator writes an auto_approve rule for the domain, requiring it.
	await gotoAdmin(page, '/de/admin/rules/new');
	await page.getByTestId('rule-pattern').fill(domain);
	await page.getByTestId('rule-action').selectOption('auto_approve');
	// The form's own default blankets the `request` tier. Left checked, an
	// auto-approval here would confer that blanket, and `verify.ts`'s
	// `blanketNeedsAHuman` guard scans *every* `request`-tier document in the
	// database for one sitting in an NDA-carrying group — which is exactly
	// what `nda-journey.spec.ts` creates, in the one database this whole suite
	// shares (tests/setup/e2e-db.ts). That would send this rule's decision to
	// `pending` for a reason with nothing to do with the label under test.
	// Unchecking it keeps the decision about the label alone: `auto_approve`
	// with no blanket still approves the request, it just confers nothing.
	await page.getByTestId('rule-tier-request').uncheck();
	await page.getByTestId('rule-required-label').selectOption({ label: labelKey });
	await submitAndWait(page, 'rule-create', '/admin/rules/new');

	// 3. An operator mints a facts:write token scoped to that label.
	const token = await mintTokenViaAdmin(page, ['facts:write'], [labelKey]);

	// 4. The CRM asserts the label.
	const asserted = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [labelKey] }
	});
	expect(asserted.status()).toBe(200);
	expect(await asserted.json()).toMatchObject({ pattern: domain, labels: [labelKey] });

	// 5-6. A requester at that domain submits and verifies, and lands approved.
	expect(await requestAndVerify(page, domain)).toBe('approved');

	// The negative, which is the one that matters: retract the label and the
	// same domain's next requester reaches review instead (spec §6.1) — the
	// case that proves the label decided anything, not just that the rule
	// fires regardless of it.
	const retracted = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [] }
	});
	expect(await retracted.json()).toMatchObject({ labels: [] });

	// 7. A second requester at that domain reaches `pending`, not approved.
	expect(await requestAndVerify(page, domain)).toBe('pending');
});

test('refuses a label the token may not assert', async ({ page, request }) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	const ownKey = `own-${stamp}`;
	const otherKey = `other-${stamp}`;

	await createLabelViaAdmin(page, ownKey);
	await createLabelViaAdmin(page, otherKey);

	// Scoped to `ownKey` only, so `otherKey` — a real label, just outside this
	// token's authority — is the case Ruling B refuses.
	const token = await mintTokenViaAdmin(page, ['facts:write'], [ownKey]);

	const response = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: `${stamp}.example`, labels: [otherKey] }
	});

	expect(response.status()).toBe(422);
	// A caller that cannot tell which label was refused cannot fix its
	// configuration — the response names the key.
	expect((await response.json()).message).toContain(otherKey);

	// The refusal must not have written anything either (assertFacts checks
	// authority before its transaction) — read the domain's set back with the
	// same token, which GET accepts since it only checks the facts:write
	// capability, not per-label authority.
	const read = await request.get(`/api/v1/facts?pattern=${stamp}.example`, {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(await read.json()).toMatchObject({ labels: [] });
});

test('refuses a pattern longer than a DNS name', async ({ page, request }) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	const key = `len-${stamp}`;
	await createLabelViaAdmin(page, key);
	const token = await mintTokenViaAdmin(page, ['facts:write'], [key]);

	// `RULE_PATTERN` bounds the shape and not the size, and this pattern
	// satisfies it: length is the only thing refusing it. Unbounded, a
	// `facts:write` token could store megabyte patterns in `domain_label`,
	// which the console's facts page lists whole; and `labelIdsForDomain`
	// looks up nothing for a domain past this length on the strength of no
	// stored pattern being longer.
	const response = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: `${'a'.repeat(260)}.example`, labels: [key] }
	});

	expect(response.status()).toBe(400);
});

test('refuses a facts call from an activity:read token', async ({ page, request }) => {
	await signInAsAdmin(page);
	const token = await mintTokenViaAdmin(page, ['activity:read']);

	const response = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: 'acme.example', labels: [] }
	});
	expect(response.status()).toBe(403);
});
