import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import {
	createApiClientViaAdmin,
	gotoAdmin,
	seedRequestForAgreement,
	signInAsAdmin,
	submitAndWait,
	uploadFile
} from '../helpers/admin';
import { blankPdf } from '../helpers/pdf';
import { awaitCharts, awaitHydration } from '../helpers/hydration';

const PASSES = [
	{ label: '1440x900-en', width: 1440, height: 900, locale: 'en' },
	{ label: '1440x900-de', width: 1440, height: 900, locale: 'de' },
	{ label: '900x900-de', width: 900, height: 900, locale: 'de' }
];

const ROUTES: [slug: string, path: string][] = [
	['overview', '/admin'],
	['insights', '/admin/insights'],
	['requests', '/admin/requests'],
	['grants', '/admin/grants'],
	['grants-new', '/admin/grants/new'],
	['audit', '/admin/audit'],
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
	['api-clients', '/admin/api-clients'],
	['api-clients-new', '/admin/api-clients/new'],
	['settings-branding', '/admin/settings/branding'],
	['settings-access', '/admin/settings/access'],
	['settings-sign-in', '/admin/settings/sign-in'],
	['settings-integrations', '/admin/settings/integrations'],
	['settings-channels', '/admin/settings/channels'],
	['states', '/admin/_states']
];

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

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
	await page.check(`input[name="documents"][value="${documentId}"]`);
	await page.click('button[type="submit"]');
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	if (!token) throw new Error(`no verification token was queued for ${email}`);

	await page.goto(`/en/access/verify?token=${encodeURIComponent(token)}`);
	await awaitHydration(page);
	await page.getByTestId('verify-confirm').click();

	// Verification clears `submitted_email`, so the address is on the requester only.
	const [row] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.innerJoin(requester, eq(requester.id, accessRequest.requesterId))
		.where(eq(requester.email, email));
	if (!row) throw new Error(`no access request was recorded for ${email}`);
	return row.id;
}

/** Leaves the browser on the one response that shows the secret: any `goto` dismisses it. */
async function revealSecret(page: Page, locale: string): Promise<void> {
	await createApiClientViaAdmin(page, ['activity:read'], { locale });
}

/** Behind no agreement, so a grant on it is active at once and has an expiry date. */
async function seedPlainDocument(page: Page): Promise<string> {
	const stamp = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;

	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-de').fill(`Berichte ${stamp}`);
	await page.getByTestId('category-name-en').fill(`Reports ${stamp}`);
	await submitAndWait(page, 'category-create', '?/create');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(`Pentest ${stamp}`);
	await page.getByTestId('document-category').selectOption({ label: `Berichte ${stamp}` });
	await page.getByTestId('document-tier-request').click();
	await submitAndWait(page, 'save-bar-save', '/admin/documents/new');
	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
	const documentId = page.url().split('/').pop()!;

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	return documentId;
}

async function approveFromQueue(page: Page, email: string, termDays?: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/requests');
	await page.getByRole('row').filter({ hasText: email }).getByRole('link').first().click();
	await awaitHydration(page);
	await page.getByTestId('decision-verdict-approve').check();
	if (termDays) await page.getByTestId('decision-term-days').fill(termDays);
	await submitAndWait(page, 'decision-approve', '?/decide');
}

async function seedConsole(page: Page): Promise<[slug: string, path: string][]> {
	const { db, close } = createDb(databaseUrl!);
	try {
		// The order matters: /request takes five submissions an hour, so four; an approval needs a
		// renderable agreement, so its retirement comes last; only an active grant, one without an
		// agreement, can be revoked.
		const seeded = await seedRequestForAgreement(page, db);

		const pendingRequestId = await seedRealisticRequest(
			page,
			db,
			seeded.documentId,
			'j.moreau@acme.example',
			'Jean Moreau',
			'Acme Industrie SA'
		);

		await gotoAdmin(page, `/de/admin/requests/${seeded.requestId}`);
		await page.getByTestId('decision-verdict-approve').check();
		await submitAndWait(page, 'decision-approve', '?/decide');

		await gotoAdmin(page, `/de/admin/documents/${seeded.documentId}`);
		await uploadFile(page, 'de', {
			name: `report-${Date.now().toString(36)}.pdf`,
			buffer: Buffer.from(await blankPdf(2))
		});

		await revealSecret(page, 'de');

		const plain = await seedPlainDocument(page);

		await seedRealisticRequest(
			page,
			db,
			plain,
			's.oyelaran@zollern.example',
			'Simi Oyelaran',
			'Zollern GmbH & Co. KG'
		);
		await approveFromQueue(page, 's.oyelaran@zollern.example', '3');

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
			.locator('summary[data-testid^="grant-revoke-"]');
		const revokeId = await revoke.getAttribute('data-testid');
		if (!revokeId) throw new Error('no revoke control on the grant just approved');
		await page.getByTestId(revokeId.replace('grant-revoke-', 'grant-actions-')).click();
		await page.getByTestId(revokeId).click();
		await submitAndWait(page, `${revokeId}-confirm`, '?/revoke');

		const [template] = await db
			.select({ id: ndaTemplate.id })
			.from(ndaTemplate)
			.where(eq(ndaTemplate.slug, seeded.agreementSlug));
		if (!template) throw new Error(`no agreement row for ${seeded.agreementSlug}`);
		await db
			.update(ndaTemplateVersion)
			.set({ retiredAt: new Date() })
			.where(eq(ndaTemplateVersion.templateId, template.id));

		await gotoAdmin(page, '/de/admin/grants?segment=all');
		const grantTestId = await page
			.locator('tbody tr[data-testid^="grant-"]')
			.first()
			.getAttribute('data-testid');

		const entries: [string, string][] = [
			['request-detail', `/admin/requests/${pendingRequestId}`],
			['document-detail', `/admin/documents/${seeded.documentId}`]
		];
		if (grantTestId) {
			entries.push(['grant-detail', `/admin/grants/${grantTestId.slice('grant-'.length)}`]);
		}
		return entries;
	} finally {
		await close();
	}
}

test('photograph the console', { tag: '@shots' }, async ({ page }) => {
	test.setTimeout(15 * 60 * 1000);

	// Playwright's per-action default is the test timeout, so one bad selector would spend all of it.
	page.setDefaultTimeout(15_000);

	await signInAsAdmin(page);
	const seeded = await seedConsole(page);

	const overflows: string[] = [];

	for (const pass of PASSES) {
		await page.setViewportSize({ width: pass.width, height: pass.height });
		await mkdir(`screenshots/${pass.label}`, { recursive: true });

		for (const [slug, path] of [...ROUTES, ...seeded]) {
			await gotoAdmin(page, `/${pass.locale}${path}`);
			await awaitCharts(page);
			await page.screenshot({ path: `screenshots/${pass.label}/${slug}.png` });

			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			if (overflow > 1) overflows.push(`${pass.label}/${slug} by ${overflow}px`);
		}

		// Outside the loop: its next `goto` would dismiss the reveal.
		await revealSecret(page, pass.locale);
		await page.screenshot({ path: `screenshots/${pass.label}/tokens-reveal.png` });
	}

	console.log(
		overflows.length === 0
			? 'no horizontal overflow on any captured route'
			: `horizontal overflow:\n  ${overflows.join('\n  ')}`
	);
});
