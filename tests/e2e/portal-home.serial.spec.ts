import { readFile } from 'node:fs/promises';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { UPDATE_KINDS } from '../../src/lib/content-types';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	certification,
	controlGroupTranslation,
	document as documentTable,
	documentTranslation,
	outboundEmail,
	subprocessor,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import {
	cleanupPortal,
	cleanupPostureStatements,
	seedPortal,
	seedPostureStatements,
	type PortalSeed
} from '../helpers/portal';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { applyFixtureTheme, FIXTURE_THEME, resetTheme, withBranding } from '../helpers/theme';
import { unzip } from '../helpers/zip';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
});

test.afterAll(async () => {
	try {
		await resetTheme(db);
	} finally {
		try {
			if (seed) await cleanupPortal(db, seed);
		} finally {
			await closeDb?.();
		}
	}
});

test.describe('default theme', () => {
	test('answers "certified, until when, where is the proof" in the panel', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trust Center');
		await expect(page.locator('h1')).toHaveCount(1);
		await expect(page).toHaveTitle('Overview – Trust Center');
		await expect(page.getByTestId('home-lead')).toHaveCount(0);
		await expect(page.locator('meta[name="description"]')).toHaveAttribute(
			'content',
			'Security, privacy and compliance information.'
		);

		const panel = page.getByTestId('stand-panel');
		await expect(panel.getByRole('heading', { name: 'At a glance' })).toBeVisible();

		const [valid, expiring] = seed!.certifications;
		const first = panel.getByTestId(`certification-${valid!.slug}`);
		await expect(first).toContainText('ISO/IEC 27001:2022');
		await expect(first).toContainText(
			/Audited by TÜV Nord CERT\. Valid until [A-Z][a-z]{2} \d{1,2}, \d{4}\./
		);
		await expect(first.locator('[data-tone]')).toHaveText('Current');
		await expect(first.getByRole('link')).toHaveAccessibleName('Certificate, ISO/IEC 27001:2022');
		await expect(first.getByRole('link')).toHaveAttribute(
			'href',
			`/api/documents/${seed!.documents.public.fileId}`
		);

		const second = panel.getByTestId(`certification-${expiring!.slug}`);
		await expect(second).toContainText('Audited by Bureau Veritas.');
		await expect(second.locator('[data-tone="warn"]')).toHaveText('Expiring soon');
		await expect(second.getByRole('link')).toHaveCount(0);

		await expect(panel.locator('dl dt')).toHaveText(['ISO/IEC 27001:2022', 'ISO 22301:2019']);
		await expect(panel.getByTestId('stand-last-updated').locator('time')).toHaveAttribute(
			'datetime',
			/^\d{4}-\d{2}-\d{2}T/
		);
		await expect(panel.getByTestId('stand-status-page')).toHaveCount(0);
	});

	test('lists the first documents with a plain-word access and the right action', async ({
		page
	}) => {
		await page.goto('/en');
		const band = page.getByTestId('home-documents');
		await expect(band.getByRole('heading', { name: 'Documents' })).toBeVisible();
		await expect(band.getByRole('link', { name: 'All 3 documents' })).toHaveAttribute(
			'href',
			'/en/documents'
		);

		const { public: open, request, nda } = seed!.documents;
		const publicRow = band.getByTestId(`home-document-${open.slug}`);
		await expect(publicRow).toContainText('ISO/IEC 27001 certificate');
		await expect(publicRow).toContainText('Public');
		await expect(publicRow.getByRole('link', { name: /^Download PDF/ })).toHaveAttribute(
			'href',
			`/api/documents/${open.fileId}`
		);

		const requestRow = band.getByTestId(`home-document-${request.slug}`);
		await expect(requestRow).toContainText('On request');
		const requestLink = requestRow.getByRole('link', { name: /^Request access/ });
		await expect(requestLink).toHaveAttribute('href', `/en/request?document=${request.id}`);

		const ndaRow = band.getByTestId(`home-document-${nda.slug}`);
		await expect(ndaRow).toContainText('NDA required');
		await expect(ndaRow.getByRole('link', { name: /^Request access/ })).toHaveAttribute(
			'href',
			`/en/request?document=${nda.id}`
		);

		await expect(page.getByTestId('header-request-access')).toHaveAttribute('href', '/en/request');
	});

	test('says when a certificate or a listed document is a file in another language', async ({
		page
	}) => {
		const { slug, fileId } = seed!.documents.public;
		const [certified] = seed!.certifications;
		for (const [locale, notices] of [
			['de', 1],
			['en', 0]
		] as const) {
			await page.goto(`/${locale}`);
			const row = page.getByTestId(`home-document-${slug}`);
			const certificate = page.getByTestId(`certification-${certified!.slug}`);
			await expect(certificate.getByRole('link')).toHaveAttribute(
				'href',
				`/api/documents/${fileId}`
			);
			await expect(row.getByTestId('fallback-notice')).toHaveCount(notices);
			await expect(certificate.getByTestId('fallback-notice')).toHaveCount(notices);
		}
	});

	test('says when a control group is named only in another language', async ({ page }) => {
		const { id, slug } = seed!.controlGroups[0]!;
		const [english] = await db
			.delete(controlGroupTranslation)
			.where(and(eq(controlGroupTranslation.groupId, id), eq(controlGroupTranslation.locale, 'en')))
			.returning();
		try {
			await page.goto('/en');
			const row = page.getByRole('listitem').filter({
				has: page.getByTestId(`home-control-group-${slug}`)
			});
			await expect(row.getByTestId('fallback-notice')).toHaveText('Only available in German.');
			await expect(row.getByRole('link')).toHaveAttribute('lang', 'de');
		} finally {
			await db.insert(controlGroupTranslation).values(english!);
		}
	});

	test('offers the public documents in one ZIP, and only those', async ({ page }) => {
		await page.goto('/en');
		const origin = new URL(page.url()).origin;
		const pack = page.getByTestId('home-public-pack');
		await expect(pack).toHaveText('Download all public documents');
		await expect(pack).toHaveAttribute('type', 'submit');
		const form = page.locator('form', { has: pack });
		await expect(form).toHaveAttribute('method', 'POST');
		await expect(form).toHaveAttribute('action', '/en/documents/pack');

		const downloading = page.waitForEvent('download');
		await pack.click();
		const download = await downloading;
		expect(download.suggestedFilename()).toMatch(/-documents-\d{4}-\d{2}-\d{2}\.zip$/);
		const names = Object.keys(await unzip(new Uint8Array(await readFile(await download.path()))));
		expect(names).toContain('iso-27001-certificate.pdf');
		expect(names).not.toContain('penetration-test-2026.pdf');
		expect(names).not.toContain('business-continuity-plan.pdf');

		const response = await page.request.post('/en/documents/pack', { headers: { origin } });
		expect(response.status()).toBe(200);
		expect(response.headers()['cache-control']).toBe('no-store');
		expect(response.headers()['set-cookie']).toBeUndefined();

		for (const method of ['GET', 'HEAD'] as const) {
			const refused = await page.request.fetch('/en/documents/pack', { method });
			expect(refused.status()).toBe(405);
			expect(refused.headers()['allow']).toBe('POST');
		}
		const forged = await page.request.post('/en/documents/pack', {
			headers: { origin: 'https://attacker.example' },
			form: {}
		});
		expect(forged.status()).toBe(403);

		expect((await page.request.post('/documents/pack', { headers: { origin } })).status()).toBe(
			404
		);

		// The files are English only, and are offered in German all the same.
		await page.goto('/de');
		await expect(page.getByTestId('home-public-pack')).toHaveText(
			'Alle öffentlichen Dokumente herunterladen'
		);
	});

	test('summarises the controls per group and lists the latest three changes', async ({ page }) => {
		await page.goto('/en');
		const controls = page.getByTestId('home-controls');
		await expect(controls.getByRole('link', { name: 'All 3 controls' })).toHaveAttribute(
			'href',
			'/en/controls'
		);
		await expect(controls.getByRole('listitem')).toHaveCount(2);
		await expect(controls.getByRole('listitem').nth(0)).toContainText('Access control');
		await expect(controls.getByRole('listitem').nth(0)).toContainText('1 of 2 in place');
		await expect(controls.getByRole('listitem').nth(1)).toContainText('Resilience');
		await expect(controls.getByRole('listitem').nth(1)).toContainText('0 of 1 in place');

		const updates = page.getByTestId('home-updates');
		const entries = updates.locator('ol > li');
		await expect(entries).toHaveCount(3);
		for (const [index, title] of [
			'Penetration test summary 2026 published',
			'Supportdesk added as a subprocessor',
			'ISO/IEC 27001 certificate renewed'
		].entries()) {
			await expect(entries.nth(index)).toContainText(title);
		}
		await expect(entries.nth(0)).toContainText(
			'The summary of this year’s external penetration test is available on request.'
		);
		await expect(updates.locator('ol > li time').first()).toHaveAttribute('datetime', /^\d{4}-/);
		await expect(updates.getByRole('link', { name: 'All updates' })).toHaveAttribute(
			'href',
			'/en/updates'
		);
	});

	test('a public document with no file offers nothing, at either width', async ({ page }) => {
		const [doc] = await db
			.insert(documentTable)
			.values({
				slug: `home-nofile-${seed!.suffix}`,
				categoryId: seed!.categories[0]!.id,
				tier: 'public',
				status: 'published',
				position: 0,
				// After the seed's three pins.
				pinPosition: 3
			})
			.returning({ id: documentTable.id, slug: documentTable.slug });
		try {
			await db
				.insert(documentTranslation)
				.values({ documentId: doc!.id, locale: 'en', title: 'Security whitepaper' });

			for (const width of [1280, 390]) {
				await page.setViewportSize({ width, height: 900 });
				await page.goto('/en');
				const row = page.getByTestId(`home-document-${doc!.slug}`);
				await expect(row).toContainText('Security whitepaper');
				await expect(row.getByRole('link')).toHaveCount(0);
				await expect(row.getByTestId(`narrow-action-${doc!.slug}`)).toHaveCount(0);
			}

			const { request } = seed!.documents;
			await expect(page.getByTestId(`narrow-action-${request.slug}`)).toBeVisible();
			await expect(
				page.getByTestId(`narrow-action-${request.slug}`).getByRole('link')
			).toHaveAttribute('href', `/en/request?document=${request.id}`);
		} finally {
			await db.delete(documentTable).where(eq(documentTable.id, doc!.id));
		}
	});

	test('drops a posture statement’s section link while that section is absent', async ({
		page
	}) => {
		const posture = await seedPostureStatements(db, seed!);
		// Only the published rows, so the restore cannot publish one the seed left unpublished.
		const subprocessorIds = (
			await db
				.select({ id: subprocessor.id })
				.from(subprocessor)
				.where(eq(subprocessor.published, true))
		).map((row) => row.id);
		try {
			await page.goto('/en');
			const hosting = page.getByTestId(`posture-${posture.hosting}`);
			await expect(hosting.getByRole('link')).toHaveAttribute('href', '/en/subprocessors');

			await db
				.update(subprocessor)
				.set({ published: false })
				.where(inArray(subprocessor.id, subprocessorIds));
			await page.goto('/en');
			await expect(hosting).toContainText('Germany only. No transfer outside the EU.');
			await expect(hosting.getByRole('link')).toHaveCount(0);
		} finally {
			await db
				.update(subprocessor)
				.set({ published: true })
				.where(inArray(subprocessor.id, subprocessorIds));
			await cleanupPostureStatements(db, posture.ids);
		}
	});

	test('names nothing by its internal word', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('home-updates')).toBeVisible();
		const text = await page.locator('body').innerText();
		// Whole words: a bare /tier/ matches inside ordinary ones. Not "scope": a seeded summary uses
		// it.
		expect(text).not.toMatch(/\b(tier|slug|grant)\b/i);
		expect(text).not.toMatch(/\bnda\b/);
		expect(text).not.toContain(seed!.documents.request.slug);
	});

	test('subscribing from the home page lands on the subscribe page’s success state', async ({
		page
	}) => {
		const email = `home-${seed!.suffix}@example.com`;
		try {
			await page.goto('/en');
			const form = page.getByTestId('home-updates').locator('form');
			await expect(form.locator('input[type="hidden"][name="topics"]')).toHaveCount(4);
			await page.getByTestId('home-subscribe-email').fill(email);
			await page.getByTestId('home-subscribe-send').click();
			await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
			await expect(page).toHaveURL(/\/en\/subscribe/);

			const [row] = await db
				.select({ id: subscription.id })
				.from(subscription)
				.where(eq(subscription.email, email));
			expect(
				(
					await db
						.select()
						.from(subscriptionTopic)
						.where(eq(subscriptionTopic.subscriptionId, row!.id))
				)
					.map((topic) => topic.topic)
					.sort()
			).toEqual([...UPDATE_KINDS].sort());
		} finally {
			// A pending mail left behind would be claimed by a later file's `drainOutbox`.
			await db.delete(outboundEmail).where(eq(outboundEmail.to, email));
			await db.delete(subscription).where(eq(subscription.email, email));
		}
	});

	test('posture statements follow the certifications, each with the link its kind asks for', async ({
		page
	}) => {
		const posture = await seedPostureStatements(db, seed!);
		try {
			await page.goto('/en');
			const panel = page.getByTestId('stand-panel');
			await expect(panel.locator('dl dt')).toHaveText([
				'ISO/IEC 27001:2022',
				'ISO 22301:2019',
				'Hosting',
				'Penetration test',
				'Privacy'
			]);

			const hosting = panel.getByTestId(`posture-${posture.hosting}`);
			await expect(hosting).toContainText('Germany only. No transfer outside the EU.');
			await expect(hosting.locator('[data-tone="ok"]')).toHaveText('Current');
			await expect(hosting.getByRole('link')).toHaveAccessibleName('Subprocessors, Hosting');
			await expect(hosting.getByRole('link')).toHaveAttribute('href', '/en/subprocessors');

			const pentest = panel.getByTestId(`posture-${posture.pentest}`);
			await expect(pentest.locator('[data-tone="warn"]')).toHaveText('On request');
			await expect(pentest.getByRole('link')).toHaveAccessibleName(
				'Request access, Penetration test'
			);
			await expect(pentest.getByRole('link')).toHaveAttribute(
				'href',
				`/en/request?document=${seed!.documents.request.id}`
			);

			const privacy = panel.getByTestId(`posture-${posture.privacy}`);
			await expect(privacy.locator('[data-tone]')).toHaveCount(0);
			await expect(privacy.getByRole('link')).toHaveAccessibleName('Learn more, Privacy');
			await expect(privacy.getByRole('link')).toHaveAttribute(
				'rel',
				'noreferrer noopener external'
			);
		} finally {
			await cleanupPostureStatements(db, posture.ids);
		}
	});

	test('reads in German, addressing the visitor formally', async ({ page }) => {
		await page.goto('/de');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trust Center');
		await expect(page.getByTestId('stand-panel')).toContainText('Auf einen Blick');
		await expect(page.getByTestId('stand-panel')).toContainText('Geprüft von TÜV Nord CERT.');
		await expect(page.getByTestId('header-request-access')).toHaveText('Zugang anfragen');
		await expect(page.getByTestId('home-subscribe-send')).toHaveText('Abonnieren');
	});
});

test.describe('the operator’s title and lead', () => {
	test('replace the product’s in the locale they were written for, and only there', async ({
		page
	}) => {
		await withBranding(db, {}, async () => {
			await signInAsAdmin(page);
			await gotoAdmin(page, '/en/admin/settings/branding');
			await page.getByTestId('branding-home-title-en').fill('Security at Nordwind');
			await page.getByTestId('branding-home-lead-en').fill('What our customers ask us first.');
			await page.getByTestId('branding-save').click();
			await expect(page.getByTestId('branding-saved')).toBeVisible();

			await page.goto('/en');
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Security at Nordwind');
			await expect(page.getByTestId('home-lead')).toHaveText('What our customers ask us first.');
			await expect(page).toHaveTitle(/^Security at Nordwind – /);
			await expect(page.locator('meta[name="description"]')).toHaveAttribute(
				'content',
				'What our customers ask us first.'
			);

			await page.goto('/de');
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trust Center');

			await gotoAdmin(page, '/en/admin/settings/branding');
			await page.getByTestId('branding-home-title-en').fill('');
			await page.getByTestId('branding-home-lead-en').fill('');
			await page.getByTestId('branding-save').click();
			await expect(page.getByTestId('branding-saved')).toBeVisible();

			await page.goto('/en');
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trust Center');
			await expect(page.locator('meta[name="description"]')).toHaveAttribute(
				'content',
				'Security, privacy and compliance information.'
			);
			await expect(page.getByTestId('home-lead')).toHaveCount(0);
		});
	});
});

test.describe('fixture theme', () => {
	test.beforeAll(async () => {
		await applyFixtureTheme(db);
	});

	test.afterAll(async () => {
		await resetTheme(db);
	});

	test('the panel lists both certifications and the status page', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(
			`${FIXTURE_THEME.organizationName} Trust Center`
		);
		await expect(page).toHaveTitle(`Overview – ${FIXTURE_THEME.organizationName}`);
		const panel = page.getByTestId('stand-panel');
		for (const item of seed!.certifications) {
			await expect(panel.getByTestId(`certification-${item.slug}`)).toBeVisible();
		}
		const status = panel.getByTestId('stand-status-page');
		await expect(status).toContainText('Service status');
		const link = status.getByRole('link', { name: /^Status page/ });
		await expect(link).toHaveAttribute('href', FIXTURE_THEME.statusPageUrl);
		await expect(link).toHaveAttribute('rel', 'noreferrer noopener external');
	});

	test('a certification without an issuer shows no "Audited by"', async ({ page }) => {
		const [target, other] = seed!.certifications;
		const [before] = await db
			.select({ issuer: certification.issuer })
			.from(certification)
			.where(eq(certification.id, target!.id));
		await db.update(certification).set({ issuer: null }).where(eq(certification.id, target!.id));
		try {
			await page.goto('/en');
			const panel = page.getByTestId('stand-panel');
			const row = panel.getByTestId(`certification-${target!.slug}`);
			await expect(row).toBeVisible();
			await expect(row).not.toContainText('Audited by');
			await expect(row).toContainText('Valid until');
			await expect(panel.getByTestId(`certification-${other!.slug}`)).toContainText('Audited by');
		} finally {
			await db
				.update(certification)
				.set({ issuer: before!.issuer })
				.where(eq(certification.id, target!.id));
		}
	});
});

test.describe('screenshots', { tag: '@shots' }, () => {
	for (const theme of ['default', 'fixture'] as const) {
		test(`the home page under the ${theme} theme`, async ({ page }) => {
			const posture = await seedPostureStatements(db, seed!);
			if (theme === 'fixture') await applyFixtureTheme(db);
			try {
				await withBranding(db, { statusPageUrl: 'https://status.example' }, async () => {
					for (const scheme of ['light', 'dark'] as const) {
						for (const [width, height] of [
							[1440, 900],
							[390, 844]
						] as const) {
							await page.setViewportSize({ width, height });
							await page.emulateMedia({ colorScheme: scheme });
							await page.goto('/en');
							await expect(page.getByTestId('home-updates')).toBeVisible();
							await page.evaluate(async () => {
								await document.fonts.ready;
							});
							await page.screenshot({
								path: `screenshots/portal/home-${theme}-${scheme}-${width}.png`,
								fullPage: true
							});
						}
					}
				});
			} finally {
				if (theme === 'fixture') await resetTheme(db);
				await cleanupPostureStatements(db, posture.ids);
			}
		});
	}
});
