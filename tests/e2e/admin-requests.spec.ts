import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { and, eq } from 'drizzle-orm';
import { createGroup } from '../../src/lib/server/access/groups';
import { createRule, deleteRule } from '../../src/lib/server/access/rules';
import { submitRequest } from '../../src/lib/server/access/requests';
import { grantGroups } from '../../src/lib/server/access/scope';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantNda,
	accessRequest,
	auditEvent,
	documentCategory,
	document,
	outboundEmail
} from '../../src/lib/server/db/schema';
import {
	gotoAdmin,
	seedRequestForAgreement,
	signInAsAdmin,
	signInAsApprover,
	submitAndWait
} from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let docA: string;
let docB: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: 'triage-fixture' })
		.returning();

	const insert = async (slug: string) => {
		const [row] = await db
			.insert(document)
			.values({ slug, categoryId: category!.id, tier: 'request', status: 'published' })
			.returning({ id: document.id });
		return row!.id;
	};

	docA = await insert('triage-fixture-a');
	docB = await insert('triage-fixture-b');
});

test.afterAll(async () => {
	await db.delete(document).where(eq(document.slug, 'triage-fixture-a'));
	await db.delete(document).where(eq(document.slug, 'triage-fixture-b'));
	await db.delete(documentCategory).where(eq(documentCategory.slug, 'triage-fixture'));
	await closeDb();
});

/**
 * A verified request, seeded through the server modules.
 *
 * The domain decides the outcome, so the caller says which it wants and gets a
 * guard rather than a surprise: the generated `nomatch-*` default matches no
 * rule and lands pending, which is the state the queue exists to resolve, while
 * a caller that has written an auto-approve rule passes its domain and expects
 * `approved`.
 */
async function verifiedRequest(
	options: { domain?: string; expect?: 'pending' | 'approved' } = {}
): Promise<{ requestId: string; email: string }> {
	const domain = options.domain ?? `nomatch-${Date.now()}.example`;
	const email = `triage-${randomUUID()}@${domain}`;

	const { requestId, magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: 'We are evaluating you as a supplier.',
		documentIds: [docA, docB],
		tiers: [],
		locale: 'de',
		linkTtlMinutes: 60
	});

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'de',
		grantTtlDays: 30
	});

	const expected = options.expect ?? 'pending';
	if (!outcome.ok || outcome.status !== expected) {
		throw new Error(`fixture request is not ${expected} — got ${JSON.stringify(outcome)}`);
	}

	return { requestId, email };
}

/** The overwhelmingly common case, named for what every case below wants. */
const pendingRequest = () => verifiedRequest();

test('an approver narrows a pending request and the requester is told', async ({ page }) => {
	const { requestId, email } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Offen');

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	// The prospect asked for both; the approver grants one.
	await page.getByTestId('decision-document-triage-fixture-b').uncheck();
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant).toBeTruthy();

	const scope = await db
		.select({ documentId: accessGrantDocument.documentId })
		.from(accessGrantDocument)
		.where(eq(accessGrantDocument.grantId, grant!.id));
	expect(scope.map((row) => row.documentId)).toEqual([docA]);

	const mail = (await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).filter(
		(row) => row.template === 'request_approved'
	);
	expect(mail).toHaveLength(1);
	// A sign-in link, not a bare portal URL: the requester's session from
	// verification is long gone by the time a human decides.
	expect(String((mail[0]?.payload as { url?: string })?.url)).toMatch(
		/\/de\/access\/verify\?token=/
	);
	// The requester's locale, recorded at verification — not the operator's.
	expect(mail[0]?.locale).toBe('de');
});

test('an approver grants a group and a term in days', async ({ page }) => {
	// The scope the approver chooses is not the one that was asked for: the
	// prospect named two documents, and the approver replaces them with a saved
	// bundle, which is the whole point of a group.
	const { requestId } = await pendingRequest();
	const slug = `e2e-pack-${randomUUID().slice(0, 8)}`;
	const groupId = await createGroup(db, { slug, position: 0 });

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await page.getByTestId('decision-document-triage-fixture-a').uncheck();
	await page.getByTestId('decision-document-triage-fixture-b').uncheck();
	await page.getByTestId(`decision-group-${slug}`).check();
	await page.getByTestId('decision-term-days').fill('14');
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(await grantGroups(db, grant!.id)).toEqual([groupId]);
	expect(grant?.termDays).toBe(14);

	// The term is what the approver chose; the expiry is derived from it. Not
	// null: nothing in this phase yet mints an inert grant.
	const days = (grant!.expiresAt!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
	expect(days).toBeGreaterThan(13);
	expect(days).toBeLessThanOrEqual(14);
});

test('a denial records a reason, mints no grant, and mails the requester', async ({ page }) => {
	const { requestId, email } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await page.fill('textarea[name="reason"]', 'Kein laufender Beschaffungsvorgang.');
	await page.getByTestId('decision-deny').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Abgelehnt');
	expect(
		await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
	).toHaveLength(0);

	const mail = (await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).filter(
		(row) => row.template === 'request_denied'
	);
	expect(mail).toHaveLength(1);
});

test('a question is mailed to the requester and the request stays open', async ({ page }) => {
	// `REQUEST-INFO-BRANCH`. The rail says what happens on this deployment —
	// whether a mail goes at all, and where the answer lands — and the queued
	// mail carries the question and the reply address the rail named.
	const { requestId, email } = await pendingRequest();
	const question = 'Über welche Gesellschaft wird der Vertrag geschlossen?';

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	// An empty question is refused, and the refusal arrives — an absence
	// assertion on the status would pass whatever the server did.
	await page.getByTestId('decision-request-info').click();
	await expect(page.getByTestId('decision-error')).toHaveText('Geben Sie eine Frage ein.');
	await expect(page.getByTestId('request-detail-status')).not.toHaveText('Rückfrage gestellt');

	const hint = (await page.getByTestId('decision-question-hint').textContent()) ?? '';
	// One of the two sentences the rail has for a staff member with an address:
	// where the answer lands, or that the question waits for a mail server.
	expect(hint.trim()).toMatch(
		/^(Die anfragende Person erhält Ihre Frage per E-Mail\. Antworten gehen an \S+, nicht in die Konsole\.|Es ist kein Mailserver eingerichtet \(SMTP_URL\)\. Die Frage wird verschickt, wenn innerhalb von sieben Tagen einer eingerichtet wird, danach verworfen\. Um die anfragende Person früher zu erreichen, wenden Sie sich direkt an sie\.)$/
	);

	await page.getByTestId('decision-question').fill(question);
	await page.getByTestId('decision-request-info').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Rückfrage gestellt');
	// Redirected back to the request, so the address bar holds no action and a
	// reload is a GET rather than a second question.
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));
	// Still undecided, so the rail is still there for the decision itself.
	await expect(page.getByTestId('decision-approve')).toBeVisible();

	await page.reload();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Rückfrage gestellt');

	const questions = (
		await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))
	).filter((row) => row.template === 'request_question');
	expect(questions, 'one question, however often the page is reloaded').toHaveLength(1);
	const [mail] = questions;
	const payload = mail!.payload as { question: string; replyTo?: string };
	expect(payload.question).toBe(question);

	// A staff record always carries the address the IdP released, so the asker
	// is the reply address here; the rail must have named it unless mail is off.
	expect(payload.replyTo).toBeTruthy();
	if (!hint.includes('SMTP_URL')) expect(hint).toContain(payload.replyTo!);

	expect(
		await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
	).toHaveLength(0);
});

test('two submits of one question form send it once, and a later question is still sent', async ({
	page
}) => {
	// A double click on the native POST, or a colleague's tab opened before the
	// question went out, must not mail the requester twice; a follow-up asked
	// from the page as it now stands is a question of its own.
	const { requestId, email } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	const counts = async () => ({
		mails: (await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).filter(
			(row) => row.template === 'request_question'
		).length,
		events: (
			await db
				.select({ id: auditEvent.id })
				.from(auditEvent)
				.where(
					and(
						eq(auditEvent.subjectId, requestId),
						eq(auditEvent.action, 'access_request.info_requested')
					)
				)
		).length
	});

	// The form as this page rendered it, posted twice at once, neither waiting
	// for the other's answer. Accepting HTML, as a browser's native POST does,
	// or SvelteKit answers the redirect as JSON with a 200.
	const seen = await page.locator('input[name="questionAskedAt"]').inputValue();
	const submit = () =>
		page.request.post(`/de/admin/requests/${requestId}?/requestInfo`, {
			form: { question: 'Erste Frage?', questionAskedAt: seen },
			headers: { origin: new URL(page.url()).origin, accept: 'text/html' },
			maxRedirects: 0
		});
	const statuses = (await Promise.all([submit(), submit()])).map((response) => response.status());
	// One was asked and redirected back to the request; the other was refused.
	expect(statuses.sort()).toEqual([303, 409]);
	expect(await counts()).toEqual({ mails: 1, events: 1 });

	// This tab still holds the form from before the question: it is the older tab.
	await page.getByTestId('decision-question').fill('Zweite Frage?');
	await page.getByTestId('decision-request-info').click();
	await expect(page.getByTestId('decision-error')).toHaveText(/^Nicht gesendet:/);
	// The refusal renders the request as it stands, so the question that did go
	// out is on the page.
	await expect(page.getByTestId('request-detail-question-asked')).toBeVisible();
	expect(await counts()).toEqual({ mails: 1, events: 1 });

	// Asked again from that page, it is deliberate, and it is sent — with the
	// text the refusal handed back, which nobody should have to type twice.
	await expect(page.getByTestId('decision-question')).toHaveValue('Zweite Frage?');
	await page.getByTestId('decision-request-info').click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));
	expect(await counts()).toEqual({ mails: 2, events: 2 });
});

test('a queue row says whether there is work behind it, and leads there', async ({ page }) => {
	// `REDESIGN-ROW-AFFORDANCES`, A2: `Review` on a row waiting for a person,
	// `Open →` on a decided one, and an initials avatar beside the requester.
	const { requestId } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	const row = page.getByTestId(`request-${requestId}`);
	// `E2E Person`, drawn as its initials and hidden from a screen reader.
	await expect(row.locator('[aria-hidden="true"]', { hasText: /^\s*EP\s*$/ })).toBeVisible();

	const review = page.getByTestId(`request-open-${requestId}`);
	await expect(review).toHaveText(/^Prüfen/);
	// Outlined, never filled: A10's one filled button per page.
	await expect(review).toHaveAttribute('data-variant', 'secondary');

	await review.click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));

	await page.getByTestId('decision-approve').click();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	await gotoAdmin(page, '/de/admin/requests?segment=decided');
	await expect(page.getByTestId(`request-open-${requestId}`)).toHaveText(/^Öffnen/);
});

test('a decided request offers no second decision', async ({ page }) => {
	// decideRequest refuses one, so the form would only produce a 409 — and a
	// second approval would mean a second grant.
	const { requestId } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-approve').click();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
});

test('an approver waives an agreement and the grant starts immediately', async ({ page }) => {
	await signInAsAdmin(page);
	const { requestId } = await seedRequestForAgreement(page, db);

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	// The document sits in a group carrying one agreement, so the proposal names
	// exactly that one.
	await expect(page.getByTestId('requirement-row')).toHaveCount(1);

	await page.getByTestId('requirement-waive').check();
	await page.getByTestId('requirement-reason').fill('Auf Papier unterschrieben');
	await submitAndWait(page, 'decision-approve', '?/approve');

	// Nothing is outstanding, so nothing is waited on: the clock starts now.
	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant?.expiresAt).not.toBeNull();
	expect(grant?.acceptanceDueAt).toBeNull();

	// The waiver is a recorded row, not an omission — §7.3's live check at
	// delivery re-derives the requirement and would otherwise re-impose it.
	const [waiver] = await db
		.select()
		.from(accessGrantNda)
		.where(eq(accessGrantNda.grantId, grant!.id));
	expect(waiver?.disposition).toBe('waived');
	expect(waiver?.reason).toBe('Auf Papier unterschrieben');

	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.getByTestId(`grant-state-${grant!.id}`)).toHaveText('Aktiv');
});

test('an approval with an outstanding agreement waits on acceptance', async ({ page }) => {
	await signInAsAdmin(page);
	const { requestId, email } = await seedRequestForAgreement(page, db);

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	// Confirmed rather than waived: the requirement stays outstanding, and the
	// term hint stops promising a date the clock has not started for.
	await expect(page.getByTestId('requirement-waive')).not.toBeChecked();
	await expect(page.getByTestId('decision-term-hint')).toHaveText(
		'Die Laufzeit beginnt am Tag der Zustimmung, nicht heute.'
	);
	await submitAndWait(page, 'decision-approve', '?/approve');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant?.expiresAt).toBeNull();
	expect(grant?.acceptanceDueAt).not.toBeNull();

	// The mail is the one that says a step remains, not "your access is ready".
	const mail = (await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).map(
		(row) => row.template
	);
	expect(mail).toContain('request_acceptance_required');
	expect(mail).not.toContain('request_approved');

	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.getByTestId(`grant-state-${grant!.id}`)).toHaveText('Zustimmung ausstehend');
	// A grant that has not started has no end date to show.
	await expect(page.getByTestId(`grant-${grant!.id}`)).toContainText('—');
});

test('the queue never lists an unverified request', async ({ page }) => {
	// Nobody has proven they control that address, there is no decision to make,
	// and listing it would put unverified email in front of an operator.
	const email = `unverified-${randomUUID()}@nomatch-${Date.now()}.example`;
	const { requestId } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [docA],
		tiers: [],
		locale: 'de',
		linkTtlMinutes: 60
	});

	// Seeded in the same test so the absence below is measured against a queue
	// that has loaded: a verified request next to it must be listed first.
	const { requestId: listedId, email: listedEmail } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	await expect(page.getByTestId(`request-status-${listedId}`)).toHaveText('Offen');
	expect(await page.content()).toContain(listedEmail);
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveCount(0);
	expect(await page.content()).not.toContain(email);
});

test('the queue keeps its segment across a reload, and the pills carry counts', async ({
	page
}) => {
	// §11: segment state lives in the query string, which is the point of putting
	// it there — the view is shareable and survives a reload.
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// The count is deployment-wide and other workers are seeding requests of
	// their own, so what is asserted is that the pill carries a number at all —
	// any exact figure here would be a race.
	await expect(page.getByTestId('request-segment-pending')).toContainText(/\d/);

	await page.getByTestId('request-segment-decided').click();
	await expect(page).toHaveURL(/\?segment=decided$/);

	await page.reload();
	// `true`, not `page`: `SegmentedFilter` marks its selected pill
	// `aria-current="true"`, and the assertion follows the component rather than
	// what the call site intended.
	await expect(page.getByTestId('request-segment-decided')).toHaveAttribute('aria-current', 'true');
});

test('a request that has waited a day reads as aged', async ({ page }) => {
	// §9.1's age-driven variant: *a pending request turns amber once it has
	// waited more than one working day.* `RequestStateBadge` has implemented this
	// since phase 3 and nothing passed it an age.
	const { requestId } = await pendingRequest();
	await db
		.update(accessRequest)
		.set({ createdAt: new Date(Date.now() - 50 * 60 * 60 * 1000) })
		.where(eq(accessRequest.id, requestId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// Two days, from `Math.floor(waitingHours / 24)`. Asserted as the aged label
	// *arriving*, never as "Offen" being absent — an absence assertion is
	// satisfied the instant it is evaluated.
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Offen seit 2 Tg.');
});

test('the queue sorts by a column an operator clicks', async ({ page }) => {
	// The click path for the sortable header, on the first screen that draws one.
	// Sorting is client state, so this needs a hydrated page — `gotoAdmin` waits
	// for that.
	await pendingRequest();
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=all');

	// The first cell's link text, not the row's: a row's `textContent` also
	// carries the company and the date, and asserting a sort on a concatenation
	// is an assertion about the wrong string.
	const emails = () => page.locator('tbody tr td:first-child a').allTextContents();

	await page.getByTestId('request-sort-requester').click();
	await expect(page.getByRole('columnheader', { name: /Anfragende Person/ })).toHaveAttribute(
		'aria-sort',
		'ascending'
	);

	const ascending = await emails();
	expect(ascending.length).toBeGreaterThan(1);
	expect([...ascending].sort()).toEqual(ascending);
});

test('an auto-approved row names the rule that decided it', async ({ page }) => {
	// §9.1, and the property that matters: the name comes from the decision's
	// audit event. A rule edited since would otherwise be misattributed.
	const domain = `auto-${randomUUID().slice(0, 8)}.example`;
	const ruleId = await createRule(db, {
		pattern: domain,
		action: 'auto_approve',
		tiers: ['request'],
		priority: 10,
		requiredLabelId: null,
		note: null
	});

	// The rule's own domain, so evaluation reaches it and decides — the helper's
	// guard is what says it did.
	const { requestId } = await verifiedRequest({ domain, expect: 'approved' });

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=decided');

	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText(
		'Automatisch angenommen'
	);
	await expect(page.getByTestId(`request-rule-${requestId}`)).toHaveText(
		`Von der Zugangsregel ${domain} entschieden`
	);

	// The requester's own page reads the same request the same way: it once
	// drew its own badge, which said "Angenommen" for what the queue calls
	// automatic.
	const [row] = await db
		.select({ requesterId: accessRequest.requesterId })
		.from(accessRequest)
		.where(eq(accessRequest.id, requestId));
	await gotoAdmin(page, `/de/admin/requesters/${row!.requesterId}`);
	await expect(page.getByTestId('requester-requests')).toContainText('Automatisch angenommen');

	// Rules are deployment-wide configuration, so this one goes when the case
	// does — a leftover auto-approve rule decides another spec's request.
	await deleteRule(db, ruleId);
});

test('the queue exports the segment on screen as CSV', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// The link carries the page's own query string, so what downloads matches
	// what is on screen — the audit export's rule, and the reason this button is
	// a link rather than a form.
	await page.getByTestId('request-segment-decided').click();
	await expect(page.getByTestId('request-export')).toHaveAttribute('href', /segment=decided/);

	// `page.request` shares the browser context's cookies, so the staff session
	// applies; a fresh `APIRequestContext` would have none.
	const response = await page.request.get('/de/admin/requests/export?segment=pending');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('text/csv');
	expect(response.headers()['cache-control']).toContain('no-store');

	const body = await response.text();
	expect(body.split('\r\n')[0]).toBe(
		'"id","requested_at","status","decided_at","decided_by","email","name","company","company_domain","tiers","document_count"'
	);
	expect(body).toContain(requestId);
});

test('the export is the queue’s audience, not the audit log’s', async ({ page }) => {
	// An approver reads this queue on screen, so refusing them the same rows as
	// a file would be a gate that protects nothing.
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(200);
});

test('the export refuses a caller with no staff session', async ({ page }) => {
	// A +server.ts endpoint does not run the admin layout's load, so this check
	// is the only gate on the URL. Asserted as the refusal *arriving*.
	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(403);
});

test('the decision rail keeps Approve as the page’s only filled button', async ({ page }) => {
	// §9.2, and §11's assertion stated on the screen it was written for. A10:
	// destructive is outlined until pressed, so it can never be hit by muscle
	// memory aimed at a filled button.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
	await expect(page.getByTestId('decision-approve')).toHaveAttribute('data-variant', 'primary');
	await expect(page.getByTestId('decision-deny')).toHaveAttribute('data-variant', 'danger');
	// The term field belongs to the block whose button uses it.
	await expect(
		page.getByTestId('decision-approve-block').getByTestId('decision-term-days')
	).toBeVisible();
});

test('the request detail shows what this requester did before', async ({ page }) => {
	// §9.2's panel. Verification records `access_request.pending` against the
	// requester, so a verified request has a history by construction.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.getByTestId('request-history')).toContainText('access_request.pending');

	// And it leads to the company page, which is where a domain's whole history
	// already lives.
	await page.getByTestId('request-history-company').click();
	await expect(page).toHaveURL(/\/de\/admin\/companies\//);
});

test('a decided request still shows its status and its history', async ({ page }) => {
	// The form goes away on a decision; the record does not.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');
	await expect(page.getByTestId('request-history')).toBeVisible();
	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
});
