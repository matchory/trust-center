import { eq, inArray } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	certification,
	controlEvidence,
	outboundEmail,
	subprocessor,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import { expectAccessible } from '../helpers/a11y';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import {
	cleanupPortal,
	cleanupPostureStatements,
	seedPortal,
	seedPostureStatements,
	type PortalSeed
} from '../helpers/portal';
import { applyFixtureTheme, FIXTURE_THEME, resetTheme } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const SCHEMES = ['light', 'dark'] as const;

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;
let postureIds: string[] = [];
let subscriptionId: string | undefined;
const MANAGE_TOKEN = `a11y-manage-${Date.now()}`;
// The request cases' one address; their rows and mail are removed in afterAll.
const REQUEST_EMAIL = `a11y-request-${Date.now()}@acme.example`;

// The branding setting is global, so the whole file runs in one worker, in
// order: the default-theme cases first, then the fixture theme, which is reset
// whether or not they pass.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	// Pages with something on them: an empty one passes axe trivially.
	seed = await seedPortal(db);
	// Every kind of row the home page's panel can draw, so axe judges all of them.
	postureIds = (await seedPostureStatements(db, seed)).ids;
	// A control that cites a document, so the Evidence column and its links exist
	// for axe to judge; the group's second control cites nothing.
	await db.insert(controlEvidence).values({
		controlId: seed.controlGroups[0]!.controls[0]!.id,
		documentId: seed.documents.public.id
	});
	// Both registers and the external link: one subprocessor has ended, one
	// carries an agreement. The rows go with the seed.
	await db
		.update(subprocessor)
		.set({ endedAt: new Date(Date.now() - 10 * 86_400_000) })
		.where(eq(subprocessor.id, seed.subprocessors[2]!.id));
	await db
		.update(subprocessor)
		.set({ dpaUrl: 'https://nordhost.example/dpa' })
		.where(eq(subprocessor.id, seed.subprocessors[0]!.id));
	// A confirmed subscription, so the manage page renders with its choices.
	const [row] = await db
		.insert(subscription)
		.values({
			email: `a11y-${Date.now()}@example.test`,
			locale: 'en',
			confirmedAt: new Date(),
			manageToken: MANAGE_TOKEN,
			lastNotifiedAt: new Date()
		})
		.returning({ id: subscription.id });
	subscriptionId = row!.id;
	await db.insert(subscriptionTopic).values({ subscriptionId, topic: 'document' });
});

// Each step runs whatever the one before it did: a reset that throws must not
// leave the seed behind, nor the connection open.
test.afterAll(async () => {
	try {
		// The topics go with it (cascade).
		if (subscriptionId) await db.delete(subscription).where(eq(subscription.id, subscriptionId));
		// Before the seed: the request's scope names a seeded document.
		await db.delete(accessRequest).where(eq(accessRequest.submittedEmail, REQUEST_EMAIL));
		await db.delete(outboundEmail).where(eq(outboundEmail.to, REQUEST_EMAIL));
		await resetTheme(db);
	} finally {
		try {
			await cleanupPostureStatements(db, postureIds);
		} finally {
			try {
				if (seed) await cleanupPortal(db, seed);
			} finally {
				await closeDb?.();
			}
		}
	}
});

/**
 * Proves the emulated scheme reached the page before axe judges it: the shell's
 * ground must be that scheme's canvas token. Without this a dark case that
 * silently rendered light would pass as a dark result.
 */
async function expectScheme(page: Page, scheme: (typeof SCHEMES)[number]) {
	expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(
		scheme === 'dark'
	);
	const [actual, expected] = await page.evaluate((name) => {
		const shell = document.querySelector('.portal-shell')!;
		const probe = document.createElement('div');
		probe.style.backgroundColor = `var(--ui-${name}-canvas)`;
		shell.append(probe);
		const want = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return [getComputedStyle(shell).backgroundColor, want];
	}, scheme);
	expect(actual).toBe(expected);
}

/** The pages under test, each with something that proves its content rendered. */
const PAGES = [
	// The last block on the page, so everything above it has rendered too.
	{ name: 'home page', path: '/en', ready: (page: Page) => page.getByTestId('home-updates') },
	{
		name: 'documents page',
		path: '/en/documents',
		ready: (page: Page) => page.getByTestId(`document-${seed!.documents.public.slug}`)
	},
	{
		// The filter row is part of what axe judges here: a current link and two quiet ones.
		name: 'documents page with a filter applied',
		path: '/en/documents?access=request&access=nda',
		ready: (page: Page) => page.getByTestId(`document-${seed!.documents.nda.slug}`)
	},
	{
		name: 'security controls page',
		path: '/en/controls',
		ready: (page: Page) => page.getByTestId(`control-${seed!.controlGroups[1]!.controls[0]!.slug}`)
	},
	{
		name: 'subprocessors page',
		path: '/en/subprocessors',
		ready: (page: Page) => page.getByTestId('subprocessors-former')
	},
	{
		// The fragment opens the second answer, so axe judges an open disclosure too.
		name: 'questions page',
		get path() {
			return `/en/faq#question-${seed!.answers.publicSlugs[1]}`;
		},
		ready: (page: Page) => page.getByText('In data centres in Germany.')
	},
	{
		name: 'updates page',
		path: '/en/updates',
		ready: (page: Page) => page.getByTestId(`update-${seed!.updates[3]!.slug}`)
	},
	{
		name: 'search results page',
		path: '/en/search?q=penetr',
		ready: (page: Page) => page.getByTestId('search-results')
	},
	{
		name: 'search page with nothing found',
		path: '/en/search?q=zzzznomatch',
		ready: (page: Page) => page.getByTestId('search-empty')
	},
	{
		name: 'subscribe page',
		path: '/en/subscribe',
		ready: (page: Page) => page.getByTestId('subscribe-submit')
	},
	{
		name: 'manage page',
		get path() {
			return `/en/subscribe/manage?token=${MANAGE_TOKEN}`;
		},
		ready: (page: Page) => page.getByTestId('manage-unsubscribe')
	},
	{
		name: 'confirm page',
		path: '/en/subscribe/confirm?token=none',
		ready: (page: Page) => page.getByTestId('confirm-submit')
	},
	{
		// Arrives with a document chosen, so the selected card is judged too.
		name: 'request page',
		get path() {
			return `/en/request?document=${seed!.documents.request.id}`;
		},
		ready: (page: Page) => page.getByTestId('request-steps')
	},
	{
		name: 'request page after a lapsed session',
		path: '/en/request?resume=1',
		ready: (page: Page) => page.getByTestId('resume-notice')
	}
] as const;

for (const target of PAGES) {
	test.describe(`${target.name}, default theme`, () => {
		for (const scheme of SCHEMES) {
			test(`has no accessibility violations in ${scheme} mode`, async ({ page }) => {
				await page.emulateMedia({ colorScheme: scheme });
				await page.goto(target.path);
				await expect(target.ready(page)).toBeVisible();
				await expectScheme(page, scheme);
				await expectAccessible(page);
			});
		}
	});
}

test.describe('a refused subscribe form, default theme', () => {
	for (const scheme of SCHEMES) {
		test(`has no accessibility violations in ${scheme} mode`, async ({ page }) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/subscribe');
			await page.locator('form').evaluate((form) => ((form as HTMLFormElement).noValidate = true));
			await page.getByTestId('subscribe-email').fill('not-an-email');
			await page.getByTestId('subscribe-submit').click();
			// The refusal has arrived before axe judges the page that shows it.
			await expect(page.getByTestId('subscribe-email')).toHaveAccessibleDescription(
				/valid email address/
			);
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});
	}
});

test.describe('the request page in its other states, default theme', () => {
	for (const scheme of SCHEMES) {
		test(`a refused request has no accessibility violations in ${scheme} mode`, async ({
			page
		}) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/request');
			// An address the server refuses, past the browser's own check.
			await page.locator('form[action="?/request"]').evaluate((form) => {
				(form as HTMLFormElement).noValidate = true;
			});
			await page.getByTestId('request-email').fill('not-an-email');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
				/valid email address/
			);
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});

		test(`the submitted state has no accessibility violations in ${scheme} mode`, async ({
			page
		}) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto(`/en/request?document=${seed!.documents.request.id}`);
			await page.getByTestId('request-email').fill(REQUEST_EMAIL);
			await page.getByLabel('Full name').fill('A11y Person');
			await page.getByLabel('Company', { exact: true }).fill('Acme');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});

		test(`the resume confirmation has no accessibility violations in ${scheme} mode`, async ({
			page
		}) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/request#resume');
			await page.getByTestId('resume-email').fill(REQUEST_EMAIL);
			await page.getByTestId('resume-send').click();
			await expect(page.getByTestId('resume-submitted')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});
	}
});

test.describe('the gated pages, default theme', () => {
	let holder: AccessSeed | undefined;
	let nobody: AccessSeed | undefined;

	test.beforeAll(async () => {
		// Ready and waiting rows, the notice, "Download all"; and a requester with nothing.
		holder = await seedAccess(db, { ready: 2, waiting: 1 });
		nobody = await seedAccess(db, { ready: 0, waiting: 0 });
	});

	test.afterAll(async () => {
		if (holder) await cleanupAccess(db, holder);
		if (nobody) await cleanupAccess(db, nobody);
	});

	for (const scheme of SCHEMES) {
		test(`the documents page has no accessibility violations in ${scheme} mode`, async ({
			page,
			context
		}) => {
			await signInAs(db, context, holder!.requesterId, 'en');
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/access');
			await expect(page.getByTestId(`access-waiting-${holder!.waiting[0]!.slug}`)).toBeVisible();
			await expect(page.getByTestId('access-download-all')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});

		test(`the nothing state has no accessibility violations in ${scheme} mode`, async ({
			page,
			context
		}) => {
			await signInAs(db, context, nobody!.requesterId, 'en');
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/access');
			await expect(page.getByTestId('access-nothing')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});

		test(`the verify failure has no accessibility violations in ${scheme} mode`, async ({
			page
		}) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en/access/verify?token=none');
			await page.getByTestId('verify-confirm').click();
			await expect(page.getByTestId('verify-failed')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});

		test(`an agreement page has no accessibility violations in ${scheme} mode`, async ({
			page,
			context
		}) => {
			await signInAs(db, context, holder!.requesterId, 'en');
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto(`/en/access/agreements/${holder!.templateId}`);
			await expect(page.getByTestId('agreement-body')).toBeVisible();
			await expectScheme(page, scheme);
			await expectAccessible(page);
		});
	}
});

test.describe('fixture theme', () => {
	test.beforeAll(async () => {
		await applyFixtureTheme(db);
	});

	for (const target of PAGES) {
		for (const scheme of SCHEMES) {
			test(`the ${target.name} has no accessibility violations in ${scheme} mode`, async ({
				page
			}) => {
				await page.emulateMedia({ colorScheme: scheme });
				await page.goto(target.path);
				await expect(target.ready(page)).toBeVisible();
				// The theme, not the default, is what axe is about to judge.
				await expect(page.getByTestId('header-logo')).toHaveAccessibleName(
					FIXTURE_THEME.organizationName
				);
				await expectScheme(page, scheme);
				await expectAccessible(page);
			});
		}
	}

	test('the theme is served: stylesheet, typeface and seeded content', async ({
		page,
		request
	}) => {
		const css = await (await request.get('/branding.css')).text();
		expect(css).toContain('Operator');
		expect(css).toContain('@font-face');

		const font = await request.get('/api/branding/font/400');
		expect(font.status()).toBe(200);
		expect(font.headers()['content-type']).toBe('font/woff2');

		await page.goto('/en');
		await expect(page.getByTestId(`certification-${seed!.certifications[0]!.slug}`)).toBeVisible();
	});

	test('resetTheme takes the typeface away again', async ({ request }) => {
		await resetTheme(db);
		const css = await (await request.get('/branding.css')).text();
		expect(css).not.toContain('@font-face');
	});
});

test('cleanupPortal removes every row seedPortal wrote', async () => {
	// A seed of its own, so the shared one stays available to the cases above
	// regardless of how Playwright orders a retry.
	const own = await seedPortal(db, { documents: 2 });
	expect(own.extraDocuments).toHaveLength(2);
	const ids = own.certifications.map((item) => item.id);

	const count = async () =>
		(
			await db
				.select({ id: certification.id })
				.from(certification)
				.where(inArray(certification.id, ids))
		).length;
	expect(await count()).toBe(2);

	await cleanupPortal(db, own);
	expect(await count()).toBe(0);
	// Not unused: proves the other seed's rows survived a neighbouring cleanup.
	expect(
		await db
			.select({ id: certification.id })
			.from(certification)
			.where(eq(certification.id, seed!.certifications[0]!.id))
	).toHaveLength(1);
});
