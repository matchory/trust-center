import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { API_CAPABILITIES } from '../../src/lib/api-types';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { gotoAdmin, seedRequestForAgreement, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { blankPdf } from '../helpers/pdf';
import { awaitHydration } from '../helpers/hydration';

/**
 * Not a test — a capture harness for phase 6's screenshot pass (spec §12).
 *
 * Here in `tests/e2e/` rather than in a standalone script because the built
 * server, the throwaway database and the OIDC sign-in already exist here, and
 * `playwright.config.ts`'s webServer block must not be duplicated: it carries
 * ORIGIN, BODY_SIZE_LIMIT and ADDRESS_HEADER, each for a reason a second copy
 * would lose.
 *
 * Skipped unless SHOTS=1, so a normal `pnpm test:e2e` neither pays for it nor
 * forgets it is here.
 */
test.skip(!process.env.SHOTS, 'a capture harness, not an assertion — set SHOTS=1 to run it');

/**
 * Three passes, matched to what the figures actually are rather than to a
 * viewport list. A1–A8 and A10 are drawn in **English at 1440×900**; A9 is
 * drawn in **German at 900×900** and says so in its caption bar. So the
 * comparison pass is English-wide, the A9 pass is German-narrow, and
 * German-wide is the third — §13's stress case, where a long German label
 * meets a layout measured against an English one.
 *
 * The 900px height is not incidental: §7.2 accepts a scrolling nav, and 900px
 * against 21 entries in five groups is the fit that acceptance was for.
 */
const PASSES = [
	{ label: '1440x900-en', width: 1440, height: 900, locale: 'en' },
	{ label: '1440x900-de', width: 1440, height: 900, locale: 'de' },
	{ label: '900x900-de', width: 900, height: 900, locale: 'de' }
];

/**
 * Every console route that needs no record id, **unprefixed** — each pass
 * prefixes its own locale, because the same route has to be photographed in
 * both and a hardcoded `/de` would make the English comparison impossible.
 *
 * The screens a figure covers are marked; the rest are photographed for the
 * defect sweep — overflow, a clipped label, a table that escapes its panel —
 * which is worth having even where no figure exists to compare against.
 */
const ROUTES: [slug: string, path: string][] = [
	['overview', '/admin'], // A1, A1d
	['insights', '/admin/insights'],
	['requests', '/admin/requests'], // A2
	['grants', '/admin/grants'], // A4, and A9 in the narrow pass
	['grants-new', '/admin/grants/new'],
	['audit', '/admin/audit'], // A5
	['documents', '/admin/documents'],
	['documents-new', '/admin/documents/new'],
	['documents-categories', '/admin/documents/categories'],
	['agreements', '/admin/agreements'],
	['agreements-new', '/admin/agreements/new'],
	['certifications', '/admin/certifications'],
	['certifications-new', '/admin/certifications/new'],
	['controls', '/admin/controls'],
	['controls-new', '/admin/controls/new'],
	['controls-groups', '/admin/controls/groups'],
	['subprocessors', '/admin/subprocessors'],
	['subprocessors-new', '/admin/subprocessors/new'],
	['faq', '/admin/faq'],
	['faq-new', '/admin/faq/new'],
	['updates', '/admin/updates'],
	['updates-new', '/admin/updates/new'],
	['groups', '/admin/groups'],
	['rules', '/admin/rules'],
	['rules-new', '/admin/rules/new'],
	['labels', '/admin/labels'],
	['facts', '/admin/facts'],
	['requesters', '/admin/requesters'],
	['tokens', '/admin/tokens'], // A8
	['tokens-new', '/admin/tokens/new'],
	['settings-branding', '/admin/settings/branding'], // A7
	['settings-access', '/admin/settings/access'],
	['settings-integrations', '/admin/settings/integrations'],
	['states', '/admin/_states'] // A10
];

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

/**
 * Submits and verifies one request against an already-published document,
 * under a **realistic** address.
 *
 * `seedRequestForAgreement` mints `nda-<epoch>-<uuid>@nomatch-<epoch>-<uuid>`,
 * which is right for a test asserting on a row and wrong for a photograph: a
 * 60-character address squeezes every other column, wraps the SCOPE cell and
 * the ACCESS EXPIRES header, and a comparison against a figure drawn with
 * `j.moreau@acme.example` would then report the fixture as a layout defect.
 * The rows below exist so the tables photograph at a realistic rhythm.
 *
 * Left pending on purpose: A2's figure is mostly a queue, and the Overview's
 * "Waiting for a decision" tile needs something to count.
 */
async function seedRealisticRequest(
	page: Page,
	db: Parameters<typeof seedRequestForAgreement>[1],
	documentId: string,
	email: string,
	name: string,
	company: string
): Promise<string> {
	await page.goto('/en/request');
	await awaitHydration(page);
	await page.fill('input[name="email"]', email);
	await page.fill('input[name="name"]', name);
	await page.fill('input[name="company"]', company);
	await page.check(`input[name="documentIds"][value="${documentId}"]`);
	await page.click('button[type="submit"]');
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	// Read the magic link out of the queue rather than out of Mailpit, the way
	// `seedRequestForAgreement` already does — mail is queued, not sent inline.
	const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	if (!token) throw new Error(`no verification token was queued for ${email}`);

	await page.goto(`/en/access/verify?token=${encodeURIComponent(token)}`);
	await awaitHydration(page);
	await page.getByTestId('verify-confirm').click();

	// The id, so a caller can photograph this request's detail page. Joined to
	// `requester` rather than read off the request: `submitted_email` is nulled
	// by the verification transaction above, so after this point the address
	// lives in exactly one place.
	const [row] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.innerJoin(requester, eq(requester.id, accessRequest.requesterId))
		.where(eq(requester.email, email));
	if (!row) throw new Error(`no access request was recorded for ${email}`);
	return row.id;
}

/**
 * Mints a token through the real form, leaving the browser on the list route
 * with the one-shot secret revealed.
 *
 * The landing is the point: A8's subject is that reveal, and phase 5 moved the
 * mint action onto the list so the secret appears where it is minted (§9.7).
 * It cannot be a manifest entry, because the walk's own `goto` is exactly what
 * dismisses it — so every pass mints its own and photographs where it lands.
 */
async function mintToken(page: Page, locale: string): Promise<void> {
	await gotoAdmin(page, `/${locale}/admin/tokens/new`);
	await page.getByTestId('token-name').fill(`SIEM export ${randomUUID().slice(0, 4)}`);
	for (const capability of API_CAPABILITIES) {
		await page.getByTestId(`token-capability-${capability}`).check();
	}
	await submitAndWait(page, 'token-create', '/admin/tokens');
}

/**
 * A published `request`-tier document behind **no** group, and therefore behind
 * no agreement. Returns its id.
 *
 * The distinction matters for what it makes possible downstream: §9.2's term
 * "begins with acceptance", so a grant carrying an NDA requirement has a null
 * `expires_at` until the requester signs. Only a grant with nothing to sign can
 * be active with a date on it, which is what "Expiring in 7 days" counts.
 */
async function seedPlainDocument(page: Page): Promise<string> {
	const stamp = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-slug').fill(`plain-${stamp}`);
	await page.getByTestId('category-name-de').fill(`Berichte ${stamp}`);
	await page.getByTestId('category-name-en').fill(`Reports ${stamp}`);
	await submitAndWait(page, 'category-create', '?/create');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-slug').fill(`pentest-${stamp}`);
	await page.getByTestId('document-category').selectOption({ label: `Berichte ${stamp}` });
	await page.getByTestId('document-tier').selectOption('request');
	await submitAndWait(page, 'document-create', '/admin/documents/new');
	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
	const documentId = page.url().split('/').pop()!;

	await submitAndWait(page, 'document-publish', '?/setStatus');
	return documentId;
}

/**
 * Puts a PDF on a document, through the form an operator would use.
 *
 * A6's subject is the File panel — the current file, its version, its size, who
 * uploaded it — and a document with no file photographs an empty panel that
 * compares against nothing. That is how phase 6 first read A6-2 as *"the build
 * puts an **empty** per-locale File panel at the bottom"*: half of that was the
 * layout and half was the fixture.
 */
async function uploadFile(page: Page, documentId: string, locale: string): Promise<void> {
	await gotoAdmin(page, `/de/admin/documents/${documentId}`);
	await page.getByTestId(`file-input-${locale}`).setInputFiles({
		name: `report-${Date.now().toString(36)}.pdf`,
		mimeType: 'application/pdf',
		buffer: Buffer.from(await blankPdf(2))
	});
	await submitAndWait(page, `file-upload-${locale}`, '?/uploadFile');
}

/**
 * Puts a row on each of the screens a figure covers, by driving the forms an
 * operator would drive. Returns the manifest entries whose ids only exist once
 * the seed has run.
 *
 * An approval rather than an inserted grant, and a minted token rather than an
 * inserted one, because a screenshot's job here is to show a console somebody
 * could have produced — a hand-inserted row can be in a state the forms cannot
 * reach, and then the figure is compared against a screen that does not exist.
 *
 * Everything below also writes audit events, which is A5's corpus at no extra
 * cost: the ledger photographs itself as a side effect of the seed.
 */
/**
 * Opens a verified request from the queue by its holder's address and approves
 * it, optionally setting the term first.
 *
 * By address rather than by id because `seedRealisticRequest` does not return
 * one: verification moves the address onto the requester and clears
 * `submitted_email`, so the window in which a row is identifiable by what was
 * typed into the form has already closed by the time this is called.
 */
async function approveFromQueue(page: Page, email: string, termDays?: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/requests');
	await page.getByRole('link', { name: email }).click();
	await awaitHydration(page);
	if (termDays) await page.getByTestId('decision-term-days').fill(termDays);
	await submitAndWait(page, 'decision-approve', '?/approve');
}

async function seedConsole(page: Page): Promise<[slug: string, path: string][]> {
	const { db, close } = createDb(databaseUrl!);
	try {
		// The order below is constrained in three ways, and every one of them was
		// found by running it:
		//
		// 1. **Four public submissions, not five.** `/request` allows five per
		//    client address per hour, and the walk gets its own address from
		//    `tests/e2e/fixtures.ts` — so four leaves a margin and five does not.
		// 2. **Every approval happens while the agreement still renders.** §4:
		//    `recordRequirements` refuses a decision whose required agreement has
		//    no renderable version, so the retirement that blocks a grant has to
		//    come last. Retiring earlier silently refuses the approvals after it.
		// 3. **Only an `active` grant can be revoked** — the list renders the
		//    control under `row.state === 'active'` — and a grant carrying an NDA
		//    requirement is `pending_acceptance` until somebody signs. So the row
		//    that gets revoked has to hang off the agreement-free document.
		const seeded = await seedRequestForAgreement(page, db);

		// A2's queue needs something in it, under an address that photographs
		// like the figures'. `seedRequestForAgreement` mints a 60-character
		// `nda-<epoch>-<uuid>@nomatch-<epoch>-<uuid>`, which is right for a row
		// assertion and wrong for a photograph: it squeezes every other column
		// and wraps both the SCOPE cell and the ACCESS EXPIRES header, so a
		// comparison against a figure drawn with `j.moreau@acme.example` would
		// report the fixture as a layout defect.
		const pendingRequestId = await seedRealisticRequest(
			page,
			db,
			seeded.documentId,
			'j.moreau@acme.example',
			'Jean Moreau',
			'Acme Industrie SA'
		);

		// Approve the NDA-backed request. The proposal names an agreement, so the
		// grant waits on acceptance — §4's reading, and what A4 draws.
		await gotoAdmin(page, `/de/admin/requests/${seeded.requestId}`);
		await submitAndWait(page, 'decision-approve', '?/approve');

		// The document A6 is compared against is the agreement-backed one, so the
		// file goes there rather than on the plain document the grants need.
		await uploadFile(page, seeded.documentId, 'de');

		// A8 needs a token on the list, minted through the form rather than
		// inserted so the row reads as one an operator produced.
		await mintToken(page, 'de');

		// Two grants that are live *now*, which needs a document with no
		// agreement behind it: §9.2's term "begins with acceptance", so a grant
		// still awaiting an NDA has a null `expires_at` and can be neither
		// expiring nor revocable.
		const plain = await seedPlainDocument(page);

		// One expiring inside the week — A1's "Expiring in 7 days" tile and A4's
		// "Expiring soon" segment.
		await seedRealisticRequest(
			page,
			db,
			plain,
			's.oyelaran@zollern.example',
			'Simi Oyelaran',
			'Zollern GmbH & Co. KG'
		);
		await approveFromQueue(page, 's.oyelaran@zollern.example', '3');

		// One revoked, for A4's struck-through row.
		await seedRealisticRequest(
			page,
			db,
			plain,
			'p.kowalski@jungheinrich.example',
			'Piotr Kowalski',
			'Jungheinrich AG'
		);
		await approveFromQueue(page, 'p.kowalski@jungheinrich.example');

		await gotoAdmin(page, '/de/admin/grants?segment=all');
		const revoke = page
			.locator('tr', { hasText: 'p.kowalski@jungheinrich.example' })
			.locator('[data-testid^="grant-revoke-"]');
		const revokeId = await revoke.getAttribute('data-testid');
		if (!revokeId) throw new Error('no revoke control on the grant just approved');
		await submitAndWait(page, revokeId, '?/revoke');

		// Block the NDA-backed grant, last. §4: a grant cannot be born blocked,
		// it can only become blocked, and the first of its two drifts is the
		// effective *version* being retired.
		//
		// Written straight to the column, which is what `blocked-grants.test.ts`,
		// `overview.test.ts` and `nda-templates.test.ts` all do, and for a reason
		// this seed otherwise refuses to insert state: **no code path writes
		// `nda_template_version.retired_at`.** `effectiveVersion` reads it and the
		// version page renders a badge for it, but `?/retire` on the agreement
		// sets `nda_template.retired_at` — a different column `effectiveVersion`
		// never consults. §4's first drift has no operator-reachable mechanism,
		// which is a finding of its own (A4-9) and the reason this cannot be done
		// the way an operator would.
		const [template] = await db
			.select({ id: ndaTemplate.id })
			.from(ndaTemplate)
			.where(eq(ndaTemplate.slug, seeded.agreementSlug));
		if (!template) throw new Error(`no agreement row for ${seeded.agreementSlug}`);
		await db
			.update(ndaTemplateVersion)
			.set({ retiredAt: new Date() })
			.where(eq(ndaTemplateVersion.templateId, template.id));

		// `testIdPrefix="grant"` composes as `grant-{row.id}` with no `-row-`
		// segment — read what DataTable emits, not what the call site intends.
		await gotoAdmin(page, '/de/admin/grants?segment=all');
		const grantTestId = await page
			.locator('[data-testid^="grant-"]')
			.first()
			.getAttribute('data-testid');

		// Unprefixed, like ROUTES — each pass adds its own locale.
		const entries: [string, string][] = [
			// **The pending one, not `seeded.requestId`.** That request is approved
			// during the seed so a grant exists to photograph, and a decided request
			// renders no decision rail at all — which is A3's entire subject. This
			// one is also the address A3 itself draws.
			['request-detail', `/admin/requests/${pendingRequestId}`], // A3
			['document-detail', `/admin/documents/${seeded.documentId}`] // A6
		];
		if (grantTestId) {
			entries.push(['grant-detail', `/admin/grants/${grantTestId.slice('grant-'.length)}`]);
		}
		return entries;
	} finally {
		await close();
	}
}

test('photograph the console', async ({ page }) => {
	// Three passes over thirty-odd routes, behind a sign-in. The 30s default is
	// for an assertion, not a walk.
	test.setTimeout(15 * 60 * 1000);

	// But a *locator* still gets seconds, not the whole budget. Playwright's
	// per-action default is the test timeout, so one unresolvable selector in
	// the seed spends all fifteen minutes waiting and reports a timeout rather
	// than the selector — which is exactly how this file's first extended run
	// was debugged the slow way.
	page.setDefaultTimeout(15_000);

	await signInAsAdmin(page);
	const seeded = await seedConsole(page);

	// Collected across every pass and reported once at the end, so one wide page
	// does not stop the walk that would have found the other four.
	const overflows: string[] = [];

	for (const pass of PASSES) {
		await page.setViewportSize({ width: pass.width, height: pass.height });
		await mkdir(`screenshots/${pass.label}`, { recursive: true });

		for (const [slug, path] of [...ROUTES, ...seeded]) {
			await gotoAdmin(page, `/${pass.locale}${path}`);
			// Viewport-clipped, not `fullPage`: a mockup is a fixed frame, and a
			// full-page capture of the audit log compares against nothing.
			await page.screenshot({ path: `screenshots/${pass.label}/${slug}.png` });

			// The defect sweep, done by measurement rather than by eye. Twenty-six of
			// these screens have no figure to compare against, and the failure worth
			// catching on them is the one a screenshot hides: a page wider than its
			// viewport crops in the capture and looks fine.
			//
			// 1px of slack, because sub-pixel layout rounding reports a 900.5px body
			// in a 900px viewport on screens nobody would call broken.
			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			if (overflow > 1) overflows.push(`${pass.label}/${slug} by ${overflow}px`);
		}

		// Outside the manifest loop, because the reveal does not survive a
		// navigation and the loop's next `goto` is a navigation.
		await mintToken(page, pass.locale);
		await page.screenshot({ path: `screenshots/${pass.label}/tokens-reveal.png` });
	}

	// Printed rather than asserted: this file is a harness, and a horizontal
	// scrollbar is a finding to triage against a figure, not a red build.
	console.log(
		overflows.length === 0
			? 'no horizontal overflow on any captured route'
			: `horizontal overflow:\n  ${overflows.join('\n  ')}`
	);
});
