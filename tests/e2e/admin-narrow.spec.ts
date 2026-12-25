import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import {
	accessRule,
	certification,
	document as documentTable,
	documentCategory,
	documentTranslation,
	requester
} from '../../src/lib/server/db/schema';
import { seedDocument, seedRequester, seedRule } from '../setup/fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { awaitCharts } from '../helpers/hydration';

const LISTS = [
	'/de/admin',
	'/de/admin/requests',
	'/de/admin/grants',
	'/de/admin/rules',
	'/de/admin/requesters',
	'/de/admin/labels',
	'/de/admin/facts',
	'/de/admin/api-clients',
	'/de/admin/agents',
	'/de/admin/insights',
	'/de/admin/audit',
	'/de/admin/settings/integrations',
	'/de/admin/settings/channels',
	'/de/admin/controls',
	'/de/admin/certifications',
	'/de/admin/posture',
	'/de/admin/subprocessors',
	'/de/admin/faq',
	'/de/admin/updates',
	'/de/admin/documents',
	'/de/admin/agreements',
	'/de/admin/groups'
];

test('no console list makes the page scroll sideways at 390px', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await signInAsAdmin(page);

	for (const path of LISTS) {
		await gotoAdmin(page, path);
		await expect(page.locator('main h1').first(), path).toBeVisible();
		await awaitCharts(page);
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
	}
});

test('a long address, domain or title does not widen its page', async ({ page }) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const suffix = randomUUID().slice(0, 8);
	const domain = `${'gesellschaft'.repeat(5)}-${suffix}.example`;
	const requesterId = await seedRequester(db, { email: `maximiliane@${domain}` });
	const ruleId = await seedRule(db, { pattern: domain, action: 'review' });
	const slug = `lang-${suffix}`;
	const documentId = await seedDocument(db, { slug, tier: 'public' });
	await db.insert(documentTranslation).values({
		documentId,
		locale: 'de',
		title: 'Verfahrensanweisung zur Wiederherstellung geschäftskritischer Systeme '.repeat(2),
		summary: null
	});
	const [cert] = await db
		.insert(certification)
		.values({ slug, framework: `ISO ${suffix}` })
		.returning({ id: certification.id });
	try {
		await signInAsAdmin(page);
		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 844 });
			for (const path of [
				`/de/admin/requesters/${requesterId}`,
				`/de/admin/companies/${domain}`,
				`/de/admin/rules/${ruleId}`,
				`/de/admin/certifications/${cert!.id}`
			]) {
				await gotoAdmin(page, path);
				await expect(page.locator('main h1').first(), path).toBeVisible();
				const over = await page.evaluate(() => {
					const main = document.querySelector('main')!;
					const fields = [...main.querySelectorAll('select')].map(
						(field) =>
							field.getBoundingClientRect().right -
							field.closest('section, form')!.getBoundingClientRect().right
					);
					return Math.max(document.documentElement.scrollWidth - innerWidth, ...fields);
				});
				expect(over, `${path} at ${width}px`).toBeLessThanOrEqual(0);
			}
		}
	} finally {
		await db.delete(certification).where(eq(certification.id, cert!.id));
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await db.delete(accessRule).where(eq(accessRule.id, ruleId));
		await db.delete(requester).where(eq(requester.id, requesterId));
		await close();
	}
});

test('a document titled with one long file name stays inside its card in the scope picker', async ({
	page
}) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const slug = `token-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'request' });
	await db.insert(documentTranslation).values({
		documentId,
		locale: 'de',
		title: 'ISO27001_Statement_of_Applicability_2026_signed_v3.pdf',
		summary: null
	});
	try {
		await page.setViewportSize({ width: 390, height: 844 });
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/grants/new');
		await expect(page.getByTestId(`invite-document-${slug}`)).toBeVisible();
		const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
		expect(over).toBeLessThanOrEqual(0);
	} finally {
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await close();
	}
});

test('the controls header puts its buttons on a row of their own, aligned with the title', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls');

	const title = await page.locator('main h1').first().boundingBox();
	const button = await page
		.locator('main header')
		.first()
		.getByRole('link', { name: 'Maßnahmengruppen' })
		.boundingBox();
	expect(title && button, 'title and button are laid out').toBeTruthy();
	expect(Math.abs(button!.x - title!.x)).toBeLessThanOrEqual(1);
	expect(button!.y).toBeGreaterThan(title!.y);
});
