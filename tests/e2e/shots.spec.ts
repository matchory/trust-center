import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { API_CAPABILITIES } from '../../src/lib/api-types';
import { createDb } from '../../src/lib/server/db';
import { outboundEmail } from '../../src/lib/server/db/schema';
import { gotoAdmin, seedRequestForAgreement, signInAsAdmin, submitAndWait } from '../helpers/admin';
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
): Promise<void> {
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
}

async function seedConsole(page: Page): Promise<[slug: string, path: string][]> {
	const { db, close } = createDb(databaseUrl!);
	try {
		const seeded = await seedRequestForAgreement(page, db);

		// Two more rows, under addresses that photograph like the figures'. The
		// per-test client address (`tests/e2e/fixtures.ts`) gives this walk its
		// own limiter bucket, and three submissions is inside the five-per-hour
		// allowance — so this spends nobody else's and needs nobody's cleared.
		await seedRealisticRequest(
			page,
			db,
			seeded.documentId,
			'j.moreau@acme.example',
			'Jean Moreau',
			'Acme Industrie SA'
		);
		await seedRealisticRequest(
			page,
			db,
			seeded.documentId,
			'p.kowalski@jungheinrich.example',
			'Piotr Kowalski',
			'Jungheinrich AG'
		);

		// Approve it, which is what puts a grant on A4 and a decided row on A2.
		// The proposal names an agreement, so the grant waits on acceptance —
		// which is §4's reading and exactly what A4 draws, rather than a
		// shortcoming of the seed.
		await gotoAdmin(page, `/de/admin/requests/${seeded.requestId}`);
		await submitAndWait(page, 'decision-approve', '?/approve');

		// A8 needs a token on the list. Minted through the form so the reveal
		// block phase 5's move produced is on screen when the shot is taken.
		await gotoAdmin(page, '/de/admin/tokens/new');
		await page.getByTestId('token-name').fill(`shots-${randomUUID().slice(0, 8)}`);
		for (const capability of API_CAPABILITIES) {
			await page.getByTestId(`token-capability-${capability}`).check();
		}
		await submitAndWait(page, 'token-create', '/admin/tokens');

		// `testIdPrefix="grant"` composes as `grant-{row.id}` with no `-row-`
		// segment — read what DataTable emits, not what the call site intends.
		await gotoAdmin(page, '/de/admin/grants');
		const grantTestId = await page
			.locator('[data-testid^="grant-"]')
			.first()
			.getAttribute('data-testid');

		// Unprefixed, like ROUTES — each pass adds its own locale.
		const entries: [string, string][] = [
			['request-detail', `/admin/requests/${seeded.requestId}`], // A3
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

	await signInAsAdmin(page);
	const seeded = await seedConsole(page);

	for (const pass of PASSES) {
		await page.setViewportSize({ width: pass.width, height: pass.height });
		await mkdir(`screenshots/${pass.label}`, { recursive: true });

		for (const [slug, path] of [...ROUTES, ...seeded]) {
			await gotoAdmin(page, `/${pass.locale}${path}`);
			// Viewport-clipped, not `fullPage`: a mockup is a fixed frame, and a
			// full-page capture of the audit log compares against nothing.
			await page.screenshot({ path: `screenshots/${pass.label}/${slug}.png` });
		}
	}
});
