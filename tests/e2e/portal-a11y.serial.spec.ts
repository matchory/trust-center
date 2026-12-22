import { randomUUID } from 'node:crypto';
import { eq, inArray, like } from 'drizzle-orm';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	answer,
	certification,
	controlEvidence,
	outboundEmail,
	subprocessor,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import { subscribe } from '../../src/lib/server/subscriptions';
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
import { seedManageToken } from '../helpers/db';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const THEMES = ['default', 'fixture'] as const;
const SCHEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
type Scheme = (typeof SCHEMES)[number];
type Locale = 'en' | 'de';

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;
let postureIds: string[] = [];
let holder: AccessSeed | undefined;
let nobody: AccessSeed | undefined;

// On every address used here, so `afterAll` removes only this file's rows. One per case: the
// limiters count per address too.
const RUN = randomUUID().slice(0, 8);
let issued = 0;
const address = (kind: string) => `a11y-${RUN}-${kind}-${issued++}@acme.example`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
	postureIds = (await seedPostureStatements(db, seed)).ids;
	await db.insert(controlEvidence).values({
		controlId: seed.controlGroups[0]!.controls[0]!.id,
		documentId: seed.documents.public.id
	});
	await db
		.update(subprocessor)
		.set({ endedAt: new Date(Date.now() - 10 * 86_400_000) })
		.where(eq(subprocessor.id, seed.subprocessors[2]!.id));
	await db
		.update(subprocessor)
		.set({ dpaUrl: 'https://nordhost.example/dpa' })
		.where(eq(subprocessor.id, seed.subprocessors[0]!.id));
	holder = await seedAccess(db, { ready: 2, waiting: 1 });
	nobody = await seedAccess(db, { ready: 0, waiting: 0 });
});

test.afterAll(async () => {
	try {
		// Requests before the seed: a request's scope names a seeded document.
		await db.delete(subscription).where(like(subscription.email, `a11y-${RUN}-%`));
		await db.delete(accessRequest).where(like(accessRequest.submittedEmail, `a11y-${RUN}-%`));
		await db.delete(outboundEmail).where(like(outboundEmail.to, `a11y-${RUN}-%`));
		await resetTheme(db);
	} finally {
		try {
			if (holder) await cleanupAccess(db, holder);
			if (nobody) await cleanupAccess(db, nobody);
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

async function expectScheme(page: Page, scheme: Scheme) {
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

async function expectTheme(page: Page, theme: Theme) {
	const family = await page
		.locator('.portal-shell')
		.evaluate((shell) => getComputedStyle(shell).fontFamily);
	if (theme === 'fixture') {
		await expect(page.getByTestId('header-logo')).toHaveAccessibleName(
			FIXTURE_THEME.organizationName
		);
		expect(family).toMatch(/^"?Operator"?,/);
	} else {
		await expect(page.locator('header').getByRole('link').first()).toHaveText('Trust Center');
		expect(family).toMatch(/^"?Atkinson Hyperlegible Next/);
	}
}

interface Visit {
	page: Page;
	context: BrowserContext;
	locale: Locale;
}

type Undo = () => Promise<void>;

const CASES: {
	name: string;
	locales?: readonly Locale[];
	visit: (v: Visit) => Promise<void | Undo>;
}[] = [
	{
		name: 'home',
		locales: ['en', 'de'],
		visit: async ({ page, locale }) => {
			await page.goto(`/${locale}`);
			await expect(page.getByTestId('home-updates')).toBeVisible();
			await expect(page.getByTestId('certifications')).toBeVisible();
		}
	},
	{
		name: 'documents',
		visit: async ({ page }) => {
			await page.goto('/en/documents');
			await expect(page.getByTestId(`document-${seed!.documents.public.slug}`)).toBeVisible();
		}
	},
	{
		name: 'documents with a filter',
		visit: async ({ page }) => {
			await page.goto('/en/documents?access=request&access=nda');
			await expect(page.getByTestId(`document-${seed!.documents.nda.slug}`)).toBeVisible();
			await expect(page.getByTestId(`document-${seed!.documents.public.slug}`)).toHaveCount(0);
		}
	},
	{
		name: 'security controls',
		visit: async ({ page }) => {
			await page.goto('/en/controls');
			await expect(
				page.getByTestId(`control-${seed!.controlGroups[1]!.controls[0]!.slug}`)
			).toBeVisible();
		}
	},
	{
		name: 'subprocessors',
		visit: async ({ page }) => {
			await page.goto('/en/subprocessors');
			await expect(page.getByTestId('subprocessors-former')).toBeVisible();
		}
	},
	{
		name: 'questions, one open',
		visit: async ({ page }) => {
			await page.goto(`/en/faq#question-${seed!.answers.publicSlugs[1]}`);
			await expect(page.getByText('In data centres in Germany.')).toBeVisible();
		}
	},
	{
		name: 'updates',
		visit: async ({ page }) => {
			await page.goto('/en/updates');
			await expect(page.getByTestId(`update-${seed!.updates[3]!.slug}`)).toBeVisible();
		}
	},
	{
		name: 'subscribe',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe');
			await expect(page.getByTestId('subscribe-submit')).toBeVisible();
		}
	},
	{
		name: 'subscribe, refused',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe');
			await page.locator('form').evaluate((form) => ((form as HTMLFormElement).noValidate = true));
			await page.getByTestId('subscribe-email').fill('not-an-email');
			await page.getByTestId('subscribe-submit').click();
			await expect(page.getByTestId('subscribe-email')).toHaveAccessibleDescription(
				/valid email address/
			);
		}
	},
	{
		name: 'subscribe, submitted',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe');
			await page.getByTestId('subscribe-email').fill(address('subscribe'));
			await page.getByTestId('subscribe-submit').click();
			await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
		}
	},
	{
		name: 'subscribe confirm',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe/confirm?token=none');
			await expect(page.getByTestId('confirm-submit')).toBeVisible();
		}
	},
	{
		name: 'subscribe confirm, link no longer works',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe/confirm?token=none');
			await page.getByTestId('confirm-submit').click();
			await expect(page.getByTestId('confirm-expired')).toBeVisible();
		}
	},
	{
		name: 'subscribe confirm, confirmed',
		visit: async ({ page }) => {
			const pending = await subscribe(db, {
				email: address('confirm'),
				locale: 'en',
				topics: ['document'],
				ttlMinutes: 60
			});
			if (pending.kind !== 'created') throw new Error('expected a new subscription');
			await page.goto(`/en/subscribe/confirm?token=${pending.confirmToken}`);
			await page.getByTestId('confirm-submit').click();
			await expect(page.getByTestId('confirm-done')).toBeVisible();
		}
	},
	{
		name: 'subscribe manage',
		visit: async ({ page }) => {
			const token = await confirmedSubscription();
			await page.goto(`/en/subscribe/manage?token=${token}`);
			await expect(page.getByTestId('manage-topic-document')).toBeChecked();
		}
	},
	{
		name: 'subscribe manage, unsubscribed',
		visit: async ({ page }) => {
			const token = await confirmedSubscription();
			await page.goto(`/en/subscribe/manage?token=${token}`);
			await page.getByTestId('manage-unsubscribe').click();
			await expect(page.getByTestId('manage-gone')).toBeVisible();
		}
	},
	{
		name: 'search, no query',
		visit: async ({ page }) => {
			await page.goto('/en/search');
			await expect(page.getByTestId('search-intro')).toBeVisible();
		}
	},
	{
		name: 'search, results',
		visit: async ({ page }) => {
			await page.goto('/en/search?q=penetr');
			await expect(page.getByTestId('search-results')).toBeVisible();
		}
	},
	{
		name: 'search, nothing found',
		visit: async ({ page }) => {
			await page.goto('/en/search?q=zzzznomatch');
			await expect(page.getByTestId('search-empty')).toBeVisible();
		}
	},
	{
		name: 'request',
		locales: ['en', 'de'],
		visit: async ({ page, locale }) => {
			await page.goto(`/${locale}/request?document=${seed!.documents.request.id}`);
			await expect(page.getByTestId('request-steps')).toBeVisible();
			await expect(page.locator(`input[value="${seed!.documents.request.id}"]`)).toBeChecked();
		}
	},
	{
		name: 'request, refused',
		visit: async ({ page }) => {
			await page.goto('/en/request');
			await page.locator('form[action="?/request"]').evaluate((form) => {
				(form as HTMLFormElement).noValidate = true;
			});
			await page.getByTestId('request-email').fill('not-an-email');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
				/valid email address/
			);
		}
	},
	{
		name: 'request, submitted',
		visit: async ({ page }) => {
			await page.goto(`/en/request?document=${seed!.documents.request.id}`);
			await page.getByTestId('request-email').fill(address('request'));
			await page.getByLabel('Full name').fill('A11y Person');
			await page.getByLabel('Company', { exact: true }).fill('Acme');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();
		}
	},
	{
		name: 'request, after a lapsed session',
		visit: async ({ page }) => {
			await page.goto('/en/request?resume=1');
			await expect(page.getByTestId('resume-notice')).toBeVisible();
		}
	},
	{
		name: 'request, resume sent',
		visit: async ({ page }) => {
			await page.goto('/en/request#resume');
			await page.getByTestId('resume-email').fill(address('resume'));
			await page.getByTestId('resume-send').click();
			await expect(page.getByTestId('resume-submitted')).toBeVisible();
		}
	},
	{
		name: 'verify',
		visit: async ({ page }) => {
			await page.goto('/en/access/verify?token=none');
			await expect(page.getByTestId('verify-confirm')).toBeVisible();
		}
	},
	{
		name: 'verify, failed',
		visit: async ({ page }) => {
			await page.goto('/en/access/verify?token=none');
			await page.getByTestId('verify-confirm').click();
			await expect(page.getByTestId('verify-failed')).toBeVisible();
		}
	},
	{
		name: 'your documents, ready and waiting',
		visit: async ({ page, context }) => {
			await signInAs(db, context, holder!.requesterId, 'en');
			await page.goto('/en/access');
			await expect(page.getByTestId(`access-waiting-${holder!.waiting[0]!.slug}`)).toBeVisible();
			await expect(page.getByTestId('access-download-all')).toBeVisible();
		}
	},
	{
		name: 'your documents, nothing shared',
		visit: async ({ page, context }) => {
			await signInAs(db, context, nobody!.requesterId, 'en');
			await page.goto('/en/access');
			await expect(page.getByTestId('access-nothing')).toBeVisible();
		}
	},
	{
		name: 'agreements',
		visit: async ({ page, context }) => {
			await signInAs(db, context, holder!.requesterId, 'en');
			await page.goto('/en/access/agreements');
			await expect(page.getByTestId(`agreement-${holder!.agreementSlug}`)).toBeVisible();
		}
	},
	{
		name: 'one agreement',
		visit: async ({ page, context }) => {
			await signInAs(db, context, holder!.requesterId, 'en');
			await page.goto(`/en/access/agreements/${holder!.templateId}`);
			await expect(page.getByTestId('agreement-body')).toBeVisible();
		}
	},
	{
		name: 'an address that matches nothing',
		visit: async ({ page }) => {
			const response = await page.goto('/en/this-page-does-not-exist');
			expect(response?.status()).toBe(404);
			await expect(page.getByTestId('root-error')).toBeVisible();
		}
	},
	{
		// The answers are hidden, since only an empty section shows the portal's own error page.
		name: 'not found',
		visit: async ({ page }) => {
			const ids = seed!.answers.publicIds;
			await db.update(answer).set({ published: false }).where(inArray(answer.id, ids));
			const undo = async () => {
				await db.update(answer).set({ published: true }).where(inArray(answer.id, ids));
			};
			try {
				const response = await page.goto('/en/faq');
				expect(response?.status()).toBe(404);
				await expect(page.getByTestId('portal-error')).toBeVisible();
			} catch (error) {
				await undo();
				throw error;
			}
			return undo;
		}
	}
];

async function confirmedSubscription(): Promise<string> {
	const token = `a11y-manage-${randomUUID()}`;
	const [row] = await db
		.insert(subscription)
		.values({
			email: address('manage'),
			locale: 'en',
			confirmedAt: new Date(),
			lastNotifiedAt: new Date()
		})
		.returning({ id: subscription.id });
	await db.insert(subscriptionTopic).values({ subscriptionId: row!.id, topic: 'document' });
	await seedManageToken(db, row!.id, token);
	return token;
}

for (const theme of THEMES) {
	test.describe(`${theme} theme`, () => {
		if (theme === 'fixture') {
			test.beforeAll(async () => {
				await applyFixtureTheme(db);
			});
			test.afterAll(async () => {
				await resetTheme(db);
			});
		}

		for (const target of CASES) {
			for (const locale of target.locales ?? (['en'] as const)) {
				for (const scheme of SCHEMES) {
					test(`${target.name} (${locale}, ${scheme}) has no accessibility violations`, async ({
						page,
						context
					}) => {
						await page.emulateMedia({ colorScheme: scheme });
						const undo = await target.visit({ page, context, locale });
						try {
							await expectTheme(page, theme);
							await expectScheme(page, scheme);
							await expectAccessible(page);
						} finally {
							await undo?.();
						}
					});
				}
			}
		}
	});
}

test.describe('the fixture theme itself', () => {
	test.beforeAll(async () => {
		await applyFixtureTheme(db);
	});

	test.afterAll(async () => {
		await resetTheme(db);
	});

	test('is served: stylesheet, typeface and seeded content', async ({ page, request }) => {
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
		const response = await request.get('/branding.css');
		expect(response.status()).toBe(200);
		const css = await response.text();
		// The ramp is emitted for every theme, so this tells a served stylesheet
		// from an empty or error body that would also lack the typeface.
		expect(css).toContain(':root:root');
		expect(css).not.toContain('@font-face');
	});
});

test('cleanupPortal removes every row seedPortal wrote', async () => {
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
	expect(
		await db
			.select({ id: certification.id })
			.from(certification)
			.where(eq(certification.id, seed!.certifications[0]!.id))
	).toHaveLength(1);
});
