import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { defaultGrantDays } from '../../src/lib/server/access/grants';
import {
	refusesPersonalEmail,
	responseTimeDays,
	setRefusesPersonalEmail,
	setResponseTimeDays
} from '../../src/lib/server/access/portal-settings';
import { requestTiers } from '../../src/lib/server/access/scope';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { expectAccessible } from '../helpers/a11y';
import { awaitHydration } from '../helpers/hydration';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, resetTheme, withBranding } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Serial: these cases change the two access settings the request page reads,
// count the documents it offers (none, forty) and assert absence, all of which
// is global to the one e2e database. Every request, requester and queued mail a
// case creates is removed in afterAll, scoped to the addresses minted here, and
// both settings are put back to what they were.

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let savedResponseDays: Awaited<ReturnType<typeof responseTimeDays>> = null;
let savedRefuses = false;
const emails: string[] = [];

test.describe.configure({ mode: 'serial' });

function address(label: string): string {
	const email = `portal-request-${label}-${randomUUID().slice(0, 8)}@acme.example`;
	emails.push(email);
	return email;
}

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	savedResponseDays = await responseTimeDays(db);
	savedRefuses = await refusesPersonalEmail(db);
});

test.afterAll(async () => {
	try {
		await setResponseTimeDays(db, savedResponseDays);
		await setRefusesPersonalEmail(db, savedRefuses);
		if (emails.length > 0) {
			// The scope rows and the verification links cascade with the request.
			await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, emails));
			await db.delete(requester).where(inArray(requester.email, emails));
			await db.delete(outboundEmail).where(inArray(outboundEmail.to, emails));
		}
	} finally {
		await closeDb?.();
	}
});

async function fillIdentity(page: Page, email: string) {
	await page.getByTestId('request-email').fill(email);
	await page.getByLabel('Full name').fill('Julie Moreau');
	await page.getByLabel('Company', { exact: true }).fill('Acme Industrie SA');
}

// First, before anything is seeded: the serial project runs on the freshly
// provisioned database, and every serial spec before this one has removed what
// it published, so nothing is requestable.
test.describe('with no requestable document', () => {
	test('offers only "everything", already chosen, and says why', async ({ page }) => {
		await page.goto('/en/request');

		const everything = page.getByTestId('request-everything');
		await expect(everything).toBeChecked();
		await expect(page.getByTestId('request-no-documents')).toHaveText(
			'No individual documents are listed for request right now. You can still ask for everything available to your company.'
		);
		// Absence, asserted after the group above has arrived.
		await expect(page.locator('[data-testid^="request-document-"]')).toHaveCount(0);
		await expect(page.getByTestId('request-nda-note')).toHaveCount(0);

		await expectAccessible(page);
	});

	test('screenshot of the ask state with nothing listed', async ({ page }) => {
		test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/en/request');
		await expect(page.getByTestId('request-no-documents')).toBeVisible();
		await page.evaluate(async () => {
			await document.fonts.ready;
		});
		await page.screenshot({
			path: 'screenshots/portal/request-ask-none-default-light-1440.png',
			fullPage: true
		});
	});

	test('still accepts a request for everything', async ({ page }) => {
		const email = address('none');
		await page.goto('/en/request');
		await fillIdentity(page, email);
		await page.getByTestId('request-submit').click();
		await expect(page.getByTestId('request-submitted')).toBeVisible();

		const [row] = await db
			.select({ id: accessRequest.id })
			.from(accessRequest)
			.where(eq(accessRequest.submittedEmail, email));
		expect(await requestTiers(db, row!.id)).toEqual(['nda', 'request']);
	});
});

test.describe('with the seed', () => {
	let seed: PortalSeed | undefined;

	test.beforeAll(async () => {
		seed = await seedPortal(db);
	});

	test.afterAll(async () => {
		// The requests go first: their scope rows name the seeded documents.
		if (emails.length > 0) {
			await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, emails));
		}
		if (seed) await cleanupPortal(db, seed);
	});

	test('lists each requestable document by name, in the documents page order', async ({ page }) => {
		await page.goto('/en/documents?access=request&access=nda');
		const listed = await page
			.locator('[data-testid^="document-"]')
			.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')!.slice(9)));
		expect(listed.length).toBeGreaterThan(0);

		await page.goto('/en/request');
		await expect(page.getByTestId('request-everything')).toBeVisible();
		const offered = await page
			.locator('[data-testid^="request-document-"]')
			.evaluateAll((boxes) =>
				boxes.map((box) => box.getAttribute('data-testid')!.slice('request-document-'.length))
			);
		expect(offered).toEqual(listed);

		const request = page.getByTestId(`request-document-${seed!.documents.request.slug}`);
		const card = page.locator('label', { has: request });
		await expect(card).toContainText('Penetration test summary 2026');
		await expect(card).toContainText('Scope, method and remediation status');
		await expect(card).toContainText('On request');

		const nda = page.locator('label', {
			has: page.getByTestId(`request-document-${seed!.documents.nda.slug}`)
		});
		await expect(nda).toContainText('Needs an NDA');
		await expect(page.getByTestId('request-nda-note')).toHaveText(
			'Documents marked “Needs an NDA” are released once your request is approved and you have accepted a confidentiality agreement online. Accepting takes a few minutes.'
		);

		// A public document needs no request and is not offered.
		await expect(page.getByTestId(`request-document-${seed!.documents.public.slug}`)).toHaveCount(
			0
		);

		await expect(page.getByTestId('request-everything')).not.toBeChecked();
		await expect(page.locator('label', { has: page.getByTestId('request-everything') })).toHaveText(
			/Everything available to my company\s*We share all restricted documents you qualify for\./
		);
	});

	test('a link from the documents page arrives with its document chosen', async ({ page }) => {
		await page.goto(`/en/request?document=${seed!.documents.request.id}`);
		await expect(
			page.getByTestId(`request-document-${seed!.documents.request.slug}`)
		).toBeChecked();
		await expect(page.locator('input[name="documents"]:checked')).toHaveCount(1);
		await expect(page.getByTestId('request-everything')).not.toBeChecked();
	});

	test('any other ?document= value chooses nothing and says nothing', async ({ page }) => {
		for (const query of [
			`document=${seed!.documents.public.id}`,
			`document=${randomUUID()}`,
			'document=garbage-%3Cb%3Ex%3C%2Fb%3E',
			`document=${seed!.documents.request.id}&document=${seed!.documents.nda.id}`
		]) {
			const response = await page.goto(`/en/request?${query}`);
			expect(response?.status(), query).toBe(200);
			await expect(page.getByTestId('request-everything')).toBeVisible();
			await expect(page.locator('input[name="documents"]:checked'), query).toHaveCount(0);
			await expect(page.getByTestId('request-everything'), query).not.toBeChecked();
			await expect(page.getByTestId('request-error-scope'), query).toHaveCount(0);
			expect(await page.locator('main').innerText(), query).not.toContain('garbage');
		}
	});

	test('the review step promises a time only when one is set', async ({ page }) => {
		await setResponseTimeDays(db, null);
		await page.goto('/en/request');
		const review = page.getByTestId('request-step-review');
		// No time set: the step is its title alone, with no promise beneath it.
		await expect(review).toBeVisible();
		await expect(review).toHaveText('We review your request');
		expect(await review.innerText()).not.toMatch(/\d/);
		// The whole item is the drawn marker and the title: no detail line at all.
		await expect(page.getByTestId('request-steps').getByRole('listitem').nth(2)).toHaveText(
			/^\s*3\s*We review your request\s*$/
		);

		await setResponseTimeDays(db, 2);
		await page.goto('/en/request');
		await expect(review).toContainText('Usually within 2 working days.');

		await setResponseTimeDays(db, 1);
		await page.goto('/en/request');
		await expect(review).toContainText('Usually within 1 working day.');

		await page.goto('/de/request');
		await expect(review).toContainText('In der Regel innerhalb von 1 Werktag.');
		await setResponseTimeDays(db, 5);
		await page.goto('/de/request');
		await expect(review).toContainText('In der Regel innerhalb von 5 Werktagen.');
	});

	test('the other steps carry the real link lifetime and access length', async ({ page }) => {
		const days = await defaultGrantDays(db, 90);
		await page.goto('/en/request');

		const steps = page.getByTestId('request-steps');
		await expect(steps.getByRole('heading')).toHaveText('What happens next');
		const items = steps.getByRole('listitem');
		await expect(items).toHaveCount(4);
		await expect(items.nth(0)).toHaveAttribute('aria-current', 'step');
		await expect(items.nth(0)).toContainText('You send this form');
		await expect(items.nth(0)).toContainText('Takes about a minute.');
		// The suite's server runs on the default MAGIC_LINK_TTL_MINUTES.
		await expect(items.nth(1)).toContainText('We send a link that works for 30 minutes.');
		await expect(items.nth(3)).toContainText(
			`From a personal page. Access usually lasts ${days} days.`
		);
	});

	test('the personal-email notice follows its setting', async ({ page }) => {
		await setRefusesPersonalEmail(db, false);
		await page.goto('/en/request');
		await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
			'Use your company address. We send a confirmation link here.'
		);
		await expect(page.getByTestId('request-personal-email-notice')).toHaveCount(0);

		await setRefusesPersonalEmail(db, true);
		await page.goto('/en/request');
		await expect(page.getByTestId('request-personal-email-notice')).toHaveText(
			'Personal addresses such as Gmail are not accepted.'
		);
		await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
			/Personal addresses such as Gmail are not accepted\./
		);
		await setRefusesPersonalEmail(db, savedRefuses);
	});

	test('the privacy notice is linked only when the operator set one', async ({ page }) => {
		await page.goto('/en/request');
		await expect(page.getByTestId('request-privacy')).toHaveText(
			'We process these details to handle your request.'
		);
		await expect(page.getByTestId('request-privacy').getByRole('link')).toHaveCount(0);

		await withBranding(db, { privacyUrl: 'https://operator.example/privacy' }, async () => {
			await page.goto('/en/request');
			const link = page.getByTestId('request-privacy').getByRole('link', {
				name: 'Privacy notice'
			});
			await expect(link).toHaveAttribute('href', 'https://operator.example/privacy');
			await expect(link).toHaveAttribute('rel', /external/);
		});
	});

	test('asking for nothing is refused beside the choices, keeping what was typed', async ({
		page
	}) => {
		const email = address('empty');
		await page.goto('/en/request');
		await awaitHydration(page);
		await fillIdentity(page, email);
		await page.getByTestId('request-submit').click();

		const error = page.getByTestId('request-error-scope');
		await expect(error).toHaveText(
			'Choose at least one document, or everything available to your company.'
		);
		await expect(
			page.getByRole('group', { name: 'What do you need?' })
		).toHaveAccessibleDescription(
			/Choose at least one document, or everything available to your company\./
		);
		// Enhanced, nothing reloads: focus is moved to the first choice, which
		// carries the error in its own description.
		const first = page.locator('input[name="documents"]').first();
		await expect(first).toBeFocused();
		await expect(first).toHaveAccessibleDescription(
			'Choose at least one document, or everything available to your company.'
		);
		await expect(page.getByTestId('request-email')).toHaveValue(email);
		await expect(page.getByTestId('request-submitted')).toHaveCount(0);
		expect(
			await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
		).toHaveLength(0);
	});

	test('with JavaScript, a refused field takes focus', async ({ page }) => {
		await page.goto(`/en/request?document=${seed!.documents.request.id}`);
		await awaitHydration(page);
		// Passes the browser's own check, fails the server's: no top-level domain.
		await page.getByTestId('request-email').fill('julie@acme');
		await page.getByLabel('Full name').fill('Julie Moreau');
		await page.getByLabel('Company', { exact: true }).fill('Acme Industrie SA');
		await page.getByTestId('request-submit').click();

		const email = page.getByTestId('request-email');
		await expect(email).toHaveAccessibleDescription(/Please enter a valid email address\./);
		await expect(email).toBeFocused();
	});

	test('with JavaScript, sending again returns to an empty form', async ({ page }) => {
		const email = address('again');
		await page.goto(`/en/request?document=${seed!.documents.request.id}`);
		await awaitHydration(page);
		await fillIdentity(page, email);
		await page.getByTestId('request-submit').click();
		await expect(page.getByRole('heading', { level: 1, name: 'Check your inbox' })).toBeFocused();

		await page.getByRole('link', { name: 'send your request again' }).click();
		await expect(page.getByTestId('request-submit')).toBeVisible();
		await expect(page.getByTestId('request-email')).toHaveValue('');
		await expect(page.getByTestId('request-submitted')).toHaveCount(0);
	});

	test.describe('without JavaScript', () => {
		test.use({ javaScriptEnabled: false });

		test('two documents chosen by name are exactly the scope stored', async ({ page }) => {
			const email = address('nojs');
			await page.goto('/en/request');
			await page.getByTestId(`request-document-${seed!.documents.request.slug}`).check();
			await page.getByTestId(`request-document-${seed!.documents.nda.slug}`).check();
			await fillIdentity(page, email);
			await page.getByLabel('What is this for?').fill('Annual supplier review.');
			await page.getByTestId('request-submit').click();

			const submitted = page.getByTestId('request-submitted');
			await expect(submitted).toBeVisible();
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check your inbox');
			await expect(submitted).toContainText(
				`If ${email} can receive mail, a confirmation link is on its way. Open it within 30 minutes to confirm your request.`
			);

			const [row] = await db
				.select({ id: accessRequest.id, justification: accessRequest.justification })
				.from(accessRequest)
				.where(eq(accessRequest.submittedEmail, email));
			expect(row?.justification).toBe('Annual supplier review.');
			const scope = await db
				.select({ documentId: accessRequestDocument.documentId })
				.from(accessRequestDocument)
				.where(eq(accessRequestDocument.requestId, row!.id));
			expect(scope.map((item) => item.documentId).sort()).toEqual(
				[seed!.documents.request.id, seed!.documents.nda.id].sort()
			);
			expect(await requestTiers(db, row!.id)).toEqual([]);
		});

		test('a refused submission comes back as it was sent', async ({ page }) => {
			await page.goto('/en/request');
			await page.getByTestId(`request-document-${seed!.documents.request.slug}`).check();
			await page.getByTestId(`request-document-${seed!.documents.nda.slug}`).check();
			await page.getByTestId('request-email').fill('julie@acme');
			await page.getByLabel('Full name').fill('Julie Moreau');
			await page.getByLabel('Company', { exact: true }).fill('Acme Industrie SA');
			await page.getByLabel('What is this for?').fill('Annual supplier review.');
			await page.getByTestId('request-submit').click();

			await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
				/Please enter a valid email address\./
			);
			await expect(
				page.getByTestId(`request-document-${seed!.documents.request.slug}`)
			).toBeChecked();
			await expect(page.getByTestId(`request-document-${seed!.documents.nda.slug}`)).toBeChecked();
			await expect(page.getByTestId('request-everything')).not.toBeChecked();
			await expect(page.getByTestId('request-email')).toHaveValue('julie@acme');
			await expect(page.getByLabel('Full name')).toHaveValue('Julie Moreau');
			await expect(page.getByLabel('Company', { exact: true })).toHaveValue('Acme Industrie SA');
			await expect(page.getByLabel('What is this for?')).toHaveValue('Annual supplier review.');
		});

		test('the submitted page carries the steps on, and help when nothing arrives', async ({
			page
		}) => {
			const email = address('inbox');
			await page.goto(`/en/request?document=${seed!.documents.request.id}`);
			await fillIdentity(page, email);
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();

			const items = page.getByTestId('request-steps').getByRole('listitem');
			await expect(items.nth(0)).toHaveAttribute('data-state', 'done');
			await expect(items.nth(1)).toHaveAttribute('aria-current', 'step');

			const help = page.getByTestId('request-help');
			await expect(help).toHaveAttribute('open', '');
			await expect(help).toContainText('Look in your spam or quarantine folder.');
			// The suite's server sends from the placeholder MAIL_FROM, which is
			// never named (the configured case is in tests/unit/mail-sender.test.ts).
			await expect(help).not.toContainText('The sender is');
			await expect(help).toContainText(
				'Check the address above for typos, or send your request again.'
			);
			// One way on from here, and not the resume form: a first request has
			// confirmed no address that form could sign in.
			await expect(help.getByRole('link')).toHaveCount(1);
			await help.getByRole('link', { name: 'send your request again' }).click();
			await expect(page).toHaveURL(/\/en\/request$/);

			// Asking again for the same unconfirmed address is accepted.
			await fillIdentity(page, email);
			await page.getByTestId('request-everything').check();
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();
			expect(
				await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
			).toHaveLength(2);
		});

		test('the resume form works from its in-page link', async ({ page }) => {
			const email = address('resume');
			await page.goto('/en/request');
			await expect(
				page.getByText('Confirmed your address before, invited, or lost your link?')
			).toBeVisible();
			await page.getByRole('link', { name: 'Email me a new link' }).click();
			await expect(page).toHaveURL(/\/en\/request#resume$/);
			await expect(page.locator('#resume')).toContainText(
				'For people who have confirmed their address here before or were invited.'
			);
			await page.getByTestId('resume-email').fill(email);
			await page.getByTestId('resume-send').click();

			await expect(page.getByTestId('resume-submitted')).toContainText(
				`If ${email} has confirmed a request here or been invited, a sign-in link is on its way.`
			);
		});
	});
});

test.describe('with forty requestable documents', () => {
	let seed: PortalSeed | undefined;

	test.beforeAll(async () => {
		// The seed's own request and NDA documents plus thirty-eight more.
		seed = await seedPortal(db, { documents: 38 });
	});

	test.afterAll(async () => {
		if (seed) await cleanupPortal(db, seed);
	});

	test('the list stays a plain list, every card reachable by keyboard', async ({ page }) => {
		await page.goto('/en/request');
		const boxes = page.locator('input[name="documents"]');
		await expect(boxes).toHaveCount(40);

		await boxes.first().focus();
		for (let index = 1; index < 40; index++) await page.keyboard.press('Tab');
		await expect(boxes.nth(39)).toBeFocused();
		await page.keyboard.press('Space');
		await expect(boxes.nth(39)).toBeChecked();
		await page.keyboard.press('Tab');
		await expect(page.getByTestId('request-everything')).toBeFocused();

		await expectAccessible(page);
	});
});

// Not a test: the ask and confirm states, compared by eye with P2 and P3. Run
// on demand with SHOTS=1; `screenshots/` is git-ignored.
test.describe('screenshots', () => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');

	let seed: PortalSeed | undefined;
	// The figures' own sample address; three submissions stay under its limit.
	const SHOT_EMAIL = 'j.moreau@acme.example';

	test.beforeAll(async () => {
		emails.push(SHOT_EMAIL);
		seed = await seedPortal(db);
		await setResponseTimeDays(db, 2);
		await setRefusesPersonalEmail(db, true);
	});

	test.afterAll(async () => {
		try {
			await resetTheme(db);
			if (emails.length > 0) {
				await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, emails));
			}
		} finally {
			if (seed) await cleanupPortal(db, seed);
		}
	});

	async function capture(page: Page, name: string) {
		await page.evaluate(async () => {
			await document.fonts.ready;
		});
		await page.screenshot({ path: `screenshots/portal/request-${name}.png`, fullPage: true });
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(overflow, `${name} scrolls horizontally`).toBeLessThanOrEqual(0);
	}

	async function ask(page: Page) {
		await page.goto('/en/request');
		await page.getByTestId(`request-document-${seed!.documents.request.slug}`).check();
		await page.getByTestId(`request-document-${seed!.documents.nda.slug}`).check();
		await page.getByTestId('request-email').fill(SHOT_EMAIL);
		await page.getByLabel('Full name').fill('Julie Moreau');
		await page.getByLabel('Company', { exact: true }).fill('Acme Industrie SA');
	}

	const SHOTS: [number, number, 'light' | 'dark'][] = [
		[1440, 900, 'light'],
		[390, 844, 'light'],
		[1440, 900, 'dark']
	];

	for (const [width, height, scheme] of SHOTS) {
		test(`ask and submitted, ${scheme} ${width}`, async ({ page }) => {
			await page.setViewportSize({ width, height });
			await page.emulateMedia({ colorScheme: scheme });
			await ask(page);
			await capture(page, `ask-default-${scheme}-${width}`);

			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();
			await capture(page, `submitted-default-${scheme}-${width}`);
		});
	}

	test('ask, fixture theme, light 1440', async ({ page }) => {
		await applyFixtureTheme(db);
		try {
			await page.setViewportSize({ width: 1440, height: 900 });
			await ask(page);
			await capture(page, 'ask-fixture-light-1440');
		} finally {
			await resetTheme(db);
		}
	});
});
