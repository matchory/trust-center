import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { and, eq } from 'drizzle-orm';
import { createGroup } from '../../src/lib/server/access/groups';
import { createRule, deleteRule, getRule } from '../../src/lib/server/access/rules';
import { closeErasedRequests } from '../../src/lib/server/access/erasure';
import { submitRequest } from '../../src/lib/server/access/submit';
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
	outboundEmail,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import {
	gotoAdmin,
	seedRequestForAgreement,
	signInAsAdmin,
	signInAsApprover,
	submitAndWait
} from '../helpers/admin';
import { BY, seedDocumentFile } from '../setup/fixtures';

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
		await seedDocumentFile(db, row!.id);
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

/** The generated default domain matches no rule, so the request stays pending. */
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
		origin: {}
	});

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'de'
	});

	const expected = options.expect ?? 'pending';
	if (!outcome.ok || outcome.status !== expected) {
		throw new Error(`fixture request is not ${expected} — got ${JSON.stringify(outcome)}`);
	}

	return { requestId, email };
}

const pendingRequest = () => verifiedRequest();

test('an approver narrows a pending request and the requester is told', async ({ page }) => {
	const { requestId, email } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Offen');

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-document-triage-fixture-b').uncheck();
	await page.getByTestId('decision-verdict-approve').check();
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
	expect(String((mail[0]?.payload as { url?: string })?.url)).toMatch(
		/\/de\/access\/verify\?token=/
	);
	expect(mail[0]?.locale).toBe('de');
});

test('the request an erasure closed offers no decision, and says why', async ({ page }) => {
	const { requestId } = await pendingRequest();
	const [row] = await db
		.select({ requesterId: accessRequest.requesterId })
		.from(accessRequest)
		.where(eq(accessRequest.id, requestId));
	await db
		.update(requester)
		.set({ purgedAt: new Date() })
		.where(eq(requester.id, row!.requesterId!));

	await signInAsAdmin(page);
	const [staff] = await db.select({ id: staffUser.id }).from(staffUser).limit(1);
	await closeErasedRequests(db, {
		requesterId: row!.requesterId!,
		staffUserId: staff!.id,
		ip: null
	});

	await gotoAdmin(page, `/en/admin/requests/${requestId}`);
	await expect(page.getByTestId('decision-erased')).toContainText('has been erased');
	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
	await expect(page.getByTestId('request-detail-status')).toHaveText('Closed, data erased');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Erased requester');
	await gotoAdmin(page, '/en/admin/requests?segment=decided');
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Closed, data erased');
	await expect(
		page.getByTestId(`request-${requestId}`).getByRole('link', { name: 'Erased requester' })
	).toHaveCount(2);
	const csv = await page.request.get('/en/admin/requests/export?segment=decided');
	expect((await csv.text()).split('\r\n').find((line) => line.includes(requestId))).toContain(
		'"closed"'
	);
});

test('an approver grants a group and a term in days', async ({ page }) => {
	const { requestId } = await pendingRequest();
	const slug = `e2e-pack-${randomUUID().slice(0, 8)}`;
	const groupId = await createGroup(db, { slug, position: 0 }, BY);

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await page.getByTestId('decision-document-triage-fixture-a').uncheck();
	await page.getByTestId('decision-document-triage-fixture-b').uncheck();
	await page.getByTestId(`decision-group-${slug}`).check();
	await page.getByTestId('decision-verdict-approve').check();
	await page.getByTestId('decision-term-days').fill('14');
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(await grantGroups(db, grant!.id)).toEqual([groupId]);
	expect(grant?.termDays).toBe(14);

	const days = (grant!.expiresAt!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
	expect(days).toBeGreaterThan(13);
	expect(days).toBeLessThanOrEqual(14);
});

test('a refused approval keeps the scope and term that were chosen, not the ones asked for', async ({
	page
}) => {
	const { requestId } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-document-triage-fixture-b').uncheck();
	await page.getByTestId('decision-tier-request').check();
	await page.getByTestId('decision-verdict-approve').check();
	await page.getByTestId('decision-term-days').fill('7');

	await db.update(document).set({ status: 'draft' }).where(eq(document.id, docA));
	try {
		await page.getByTestId('decision-approve').click();
		await expect(page.getByTestId('decision-error')).toBeVisible();
	} finally {
		await db.update(document).set({ status: 'published' }).where(eq(document.id, docA));
	}

	await expect(page.getByTestId('decision-verdict-approve')).toBeChecked();
	await expect(page.getByTestId('decision-document-triage-fixture-b')).not.toBeChecked();
	await expect(page.getByTestId('decision-tier-request')).toBeChecked();
	await expect(page.getByTestId('decision-term-days')).toHaveValue('7');
});

test('a denial records a reason, mints no grant, and mails the requester', async ({ page }) => {
	const { requestId, email } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await page.getByTestId('decision-verdict-deny').check();
	await page.getByTestId('decision-reason').fill('Kein laufender Beschaffungsvorgang.');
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

test('the page is headed by the person, and its timeline runs from arrival to the decision', async ({
	page
}) => {
	const { requestId, email } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('E2E Person');
	await expect(page.getByTestId('request-detail-identity')).toContainText('Acme');
	await expect(page.getByTestId('request-detail-identity')).toContainText(email);
	await expect(page.getByTestId('request-detail-asked')).toContainText('triage-fixture-a');

	const steps = page.getByTestId('request-timeline').locator('li');
	const names = () => steps.evaluateAll((items) => items.map((item) => item.dataset.step));
	expect(await names()).toEqual(['submitted', 'verified', 'held', 'waiting']);
	await expect(steps.nth(2)).toContainText('Keine Zugangsregel passte.');

	await page.getByTestId('decision-verdict-deny').check();
	await page.getByTestId('decision-reason').fill('Kein laufender Beschaffungsvorgang.');
	await page.getByTestId('decision-deny').click();

	await expect(steps.last()).toContainText('Abgelehnt von');
	await expect(steps.last()).toContainText('Kein laufender Beschaffungsvorgang.');
	expect(await names()).toEqual(['submitted', 'verified', 'held', 'denied']);
});

test('a question is mailed to the requester and the request stays open', async ({ page }) => {
	const { requestId, email } = await pendingRequest();
	const question = 'Über welche Gesellschaft wird der Vertrag geschlossen?';

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await page.getByTestId('decision-verdict-request-info').check();
	await page.getByTestId('decision-request-info').click();
	await expect(page.getByTestId('decision-error')).toHaveText('Geben Sie eine Frage ein.');
	await expect(page.getByTestId('request-detail-status')).not.toHaveText('Rückfrage gestellt');

	const hint = (await page.getByTestId('decision-question-hint').textContent()) ?? '';
	expect(hint.trim()).toMatch(
		/^(Die anfragende Person erhält Ihre Frage per E-Mail\. Antworten gehen an \S+, nicht in die Konsole\.|Es ist kein Mailserver eingerichtet \(SMTP_URL\)\. Die Frage wird verschickt, wenn innerhalb von sieben Tagen einer eingerichtet wird, danach verworfen\. Um die anfragende Person früher zu erreichen, wenden Sie sich direkt an sie\.)$/
	);

	await page.getByTestId('decision-verdict-request-info').check();
	await page.getByTestId('decision-question').fill(question);
	await page.getByTestId('decision-request-info').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Rückfrage gestellt');
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));
	await expect(page.getByTestId('decision-verdict-approve')).toBeVisible();

	await page.reload();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Rückfrage gestellt');
	await expect(page.getByTestId('request-detail-question-asked')).toContainText(question);

	const questions = (
		await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))
	).filter((row) => row.template === 'request_question');
	expect(questions, 'one question, however often the page is reloaded').toHaveLength(1);
	const [mail] = questions;
	const payload = mail!.payload as { question: string; replyTo?: string };
	expect(payload.question).toBe(question);

	expect(payload.replyTo).toBeTruthy();
	if (!hint.includes('SMTP_URL')) expect(hint).toContain(payload.replyTo!);

	expect(
		await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
	).toHaveLength(0);
});

test('two submits of one question form send it once, and a later question is still sent', async ({
	page
}) => {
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

	// `accept` as a browser sends it: for `*/*` SvelteKit answers the redirect as JSON with a 200.
	const seen = await page.locator('input[name="questionAskedAt"]').inputValue();
	const submit = () =>
		page.request.post(`/de/admin/requests/${requestId}?/decide`, {
			form: { decision: 'request_info', question: 'Erste Frage?', questionAskedAt: seen },
			headers: { origin: new URL(page.url()).origin, accept: 'text/html' },
			maxRedirects: 0
		});
	const statuses = (await Promise.all([submit(), submit()])).map((response) => response.status());
	expect(statuses.sort()).toEqual([303, 409]);
	expect(await counts()).toEqual({ mails: 1, events: 1 });

	await page.getByTestId('decision-verdict-request-info').check();
	await page.getByTestId('decision-question').fill('Zweite Frage?');
	await page.getByTestId('decision-request-info').click();
	await expect(page.getByTestId('decision-error')).toHaveText(/^Nicht gesendet:/);
	await expect(page.getByTestId('request-detail-question-asked')).toBeVisible();
	expect(await counts()).toEqual({ mails: 1, events: 1 });

	await expect(page.getByTestId('decision-question')).toHaveValue('Zweite Frage?');
	await page.getByTestId('decision-verdict-request-info').check();
	await page.getByTestId('decision-request-info').click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));
	expect(await counts()).toEqual({ mails: 2, events: 2 });
});

test('a ticked tier marks the single documents it already holds, deciding and inviting', async ({
	page
}) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await expect(page.getByTestId('decision-covered-triage-fixture-b')).toBeHidden();
	await page.getByTestId('decision-tier-request').check();
	await expect(page.getByTestId('decision-covered-triage-fixture-b')).toHaveText(
		'In der Stufe enthalten'
	);

	await gotoAdmin(page, '/de/admin/grants/new');
	await page.getByTestId('invite-tier-request').check();
	await expect(page.getByTestId('invite-covered-triage-fixture-b')).toHaveText(
		'In der Stufe enthalten'
	);
});

test('a queue row says whether there is work behind it, and leads there', async ({ page }) => {
	const { requestId } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	const row = page.getByTestId(`request-${requestId}`);
	await expect(row.locator('[aria-hidden="true"]', { hasText: /^\s*EP\s*$/ })).toBeVisible();
	await expect(row.getByRole('link', { name: 'E2E Person', exact: true })).toBeVisible();

	const review = page.getByTestId(`request-open-${requestId}`);
	await expect(review).toHaveText(/^Prüfen/);
	await expect(review).toHaveAttribute('data-variant', 'secondary');

	await review.click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/requests/${requestId}$`));

	await page.getByTestId('decision-verdict-approve').check();
	await page.getByTestId('decision-approve').click();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	await gotoAdmin(page, '/de/admin/requests?segment=decided');
	await expect(page.getByTestId(`request-open-${requestId}`)).toHaveText(/^Öffnen/);
});

test('a decided request offers no second decision', async ({ page }) => {
	const { requestId } = await pendingRequest();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-verdict-approve').check();
	await page.getByTestId('decision-approve').click();
	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');

	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
});

test('an approver waives an agreement and the grant starts immediately', async ({ page }) => {
	await signInAsAdmin(page);
	const { requestId } = await seedRequestForAgreement(page, db);

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await expect(page.getByTestId('requirement-row')).toHaveCount(1);

	await page.getByTestId('requirement-waive').check();
	await page.getByTestId('requirement-reason').fill('Auf Papier unterschrieben');
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant?.expiresAt).not.toBeNull();
	expect(grant?.acceptanceDueAt).toBeNull();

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
	await expect(page.getByTestId('requirement-waive')).not.toBeChecked();
	await expect(page.getByTestId('decision-term-hint')).toHaveText(
		'Die Laufzeit beginnt am Tag der Zustimmung, nicht heute.'
	);
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant?.expiresAt).toBeNull();
	expect(grant?.acceptanceDueAt).not.toBeNull();

	const mail = (await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).map(
		(row) => row.template
	);
	expect(mail).toContain('request_acceptance_required');
	expect(mail).not.toContain('request_approved');

	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.getByTestId(`grant-state-${grant!.id}`)).toHaveText('Zustimmung ausstehend');
	await expect(page.getByTestId(`grant-${grant!.id}`)).toContainText('—');
});

test('the queue never lists an unverified request', async ({ page }) => {
	const email = `unverified-${randomUUID()}@nomatch-${Date.now()}.example`;
	const { requestId } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [docA],
		tiers: [],
		locale: 'de',
		origin: {}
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
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// Other workers add requests, so no exact count can be asserted.
	await expect(page.getByTestId('request-segment-pending')).toContainText(/\d/);

	await page.getByTestId('request-segment-decided').click();
	await expect(page).toHaveURL(/\?segment=decided$/);

	await page.reload();
	await expect(page.getByTestId('request-segment-decided')).toHaveAttribute('aria-current', 'true');
});

test('a request that has waited a day reads as aged', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await db
		.update(accessRequest)
		.set({ createdAt: new Date(Date.now() - 50 * 60 * 60 * 1000) })
		.where(eq(accessRequest.id, requestId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Offen seit 2 Tg.');
});

test('the queue sorts by a column an operator clicks', async ({ page }) => {
	await pendingRequest();
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=all');

	// An erased person sorts by the name that is stored, not by the words shown for it.
	const names = async () =>
		(await page.locator('tbody tr td:first-child a').allTextContents()).filter(
			(name) => name.trim() !== 'Gelöschte Person'
		);

	await page.getByTestId('request-sort-requester').click();
	await expect(page.getByRole('columnheader', { name: /Anfragende Person/ })).toHaveAttribute(
		'aria-sort',
		'ascending'
	);

	const ascending = await names();
	expect(ascending.length).toBeGreaterThan(1);
	expect([...ascending].sort()).toEqual(ascending);
});

test('an auto-approved row names the rule that decided it', async ({ page }) => {
	const domain = `auto-${randomUUID().slice(0, 8)}.example`;
	const ruleId = await createRule(
		db,
		{
			pattern: domain,
			action: 'auto_approve',
			tiers: ['request'],
			priority: 10,
			requiredLabelId: null,
			note: null
		},
		BY
	);

	const { requestId } = await verifiedRequest({ domain, expect: 'approved' });

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=decided');

	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText(
		'Automatisch angenommen'
	);
	await expect(page.getByTestId(`request-rule-${requestId}`)).toHaveText(
		`Von der Zugangsregel ${domain} entschieden`
	);

	const [row] = await db
		.select({ requesterId: accessRequest.requesterId })
		.from(accessRequest)
		.where(eq(accessRequest.id, requestId));
	await gotoAdmin(page, `/de/admin/requesters/${row!.requesterId}`);
	await expect(page.getByTestId('requester-requests')).toContainText('Automatisch angenommen');

	// A leftover auto-approve rule would decide another spec's request.
	await deleteRule(db, ruleId, (await getRule(db, ruleId))!.version, BY);
});

test('the queue exports the segment on screen as CSV', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	await page.getByTestId('request-segment-all').click();
	await expect(page.getByTestId('request-export')).toHaveAttribute('href', /segment=all/);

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

test('an approver sees the queue without its export, which is an admin’s', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/requests');
	await expect(page.getByTestId(`request-${requestId}`)).toBeVisible();
	await expect(page.getByTestId('request-export')).toHaveCount(0);

	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(403);
	expect(await response.text()).not.toContain(requestId);

	await page.goto('/de/admin/requests/export');
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=requests\/export$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst den Export der Anfragen nicht.'
	);
});

test('the export refuses a caller with no staff session', async ({ page }) => {
	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(403);
});

test('a decision is chosen first, and only then asks for what it needs', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	for (const hidden of ['decision-approve', 'decision-question', 'decision-reason']) {
		await expect(page.getByTestId(hidden)).toBeHidden();
	}

	await page.getByTestId('decision-verdict-deny').check();
	await expect(page.getByTestId('decision-reason')).toBeVisible();
	await expect(page.getByTestId('decision-deny')).toHaveAttribute('data-variant', 'danger');
	await expect(page.getByTestId('decision-term-days')).toBeHidden();

	await page.getByTestId('decision-verdict-approve').check();
	await expect(page.getByTestId('decision-term-days')).toBeVisible();
	await expect(page.getByTestId('decision-approve')).toHaveAttribute('data-variant', 'primary');
	await expect(page.getByTestId('decision-reason')).toBeHidden();
});

test('the request detail shows what this requester did before', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.getByTestId('request-history')).toContainText('access_request.pending');

	await page.getByTestId('request-history-company').click();
	await expect(page).toHaveURL(/\/de\/admin\/companies\//);
});

test('a decided request still shows its status and its history', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-verdict-approve').check();
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Angenommen');
	await expect(page.getByTestId('request-history')).toBeVisible();
	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
});
