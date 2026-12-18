import { randomUUID } from 'node:crypto';
import { eq, inArray, like } from 'drizzle-orm';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { HOME_LEAD_MAX, HOME_TITLE_MAX } from '../../src/lib/content-types';
import {
	parseBranding,
	setBranding,
	BRANDING_SETTING_KEY
} from '../../src/lib/server/content/branding';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	answer,
	documentTranslation,
	outboundEmail,
	setting,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { seedManageToken } from '../helpers/db';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

/**
 * The two strings a layout meets that it cannot break at a space: an operator's
 * name at the schema's 120-character limit, and a German compound noun. Each is
 * one word, so only a deliberate `overflow-wrap` keeps it inside 390px.
 */
const LONG_NAME = 'Nordwindlogistikundlagerhaltungsgesellschaft'.padEnd(120, 'x');
const LONG_TITLE = 'Auftragsverarbeitungsvereinbarungsergänzungsdokumentation 2026';
/** The operator's own home title at its limit, as one word, and a lead with one in it. */
const LONG_HOME_TITLE = 'Informationssicherheitsmanagementsystemdokumentation'.padEnd(
	HOME_TITLE_MAX,
	'x'
);
const LONG_HOME_LEAD =
	`Alles für Ihre Prüfung. ${'Datenschutzfolgenabschätzung'.padEnd(200, 'x')}`.padEnd(
		HOME_LEAD_MAX,
		' y'
	);

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;
let holder: AccessSeed | undefined;
let nobody: AccessSeed | undefined;
let previousBranding: { value: unknown } | null = null;
let manageToken = '';

const RUN = randomUUID().slice(0, 8);
let issued = 0;
const address = (kind: string) => `overflow-${RUN}-${kind}-${issued++}@acme.example`;

// The organisation name is global branding, so this file is serial and puts
// back exactly the stored row (or its absence) in afterAll.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
	// The gated document is the one that appears on the most pages: the home
	// band, the documents register, the request page's choices and search.
	await db
		.update(documentTranslation)
		.set({ title: LONG_TITLE })
		.where(eq(documentTranslation.documentId, seed.documents.request.id));

	holder = await seedAccess(db, { ready: 2, waiting: 1 });
	nobody = await seedAccess(db, { ready: 0, waiting: 0 });
	await db
		.update(documentTranslation)
		.set({ title: LONG_TITLE })
		.where(eq(documentTranslation.documentId, holder.ready[0]!.id));

	manageToken = `overflow-manage-${randomUUID()}`;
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
	await seedManageToken(db, row!.id, manageToken);

	const [stored] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
	previousBranding = stored ? { value: stored.value } : null;
	await setBranding(
		db,
		parseBranding({ ...parseBranding(stored?.value), organizationName: LONG_NAME })
	);
});

test.afterAll(async () => {
	try {
		try {
			if (previousBranding) {
				await db
					.update(setting)
					.set({ value: previousBranding.value })
					.where(eq(setting.key, BRANDING_SETTING_KEY));
			} else {
				await db.delete(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
			}
		} finally {
			// Whatever the restore did, the rows this file wrote still go.
			await db.delete(subscription).where(like(subscription.email, `overflow-${RUN}-%`));
			await db.delete(accessRequest).where(like(accessRequest.submittedEmail, `overflow-${RUN}-%`));
			await db.delete(outboundEmail).where(like(outboundEmail.to, `overflow-${RUN}-%`));
		}
	} finally {
		try {
			if (holder) await cleanupAccess(db, holder);
			if (nobody) await cleanupAccess(db, nobody);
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
 * The brief's own expression, with the offenders named on failure: "overflows"
 * cannot be acted on, the element that is wider than the window can.
 */
async function expectNoOverflow(page: Page) {
	const fits = await page.evaluate(
		() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
	);
	let offenders: string[] = [];
	if (!fits) {
		offenders = await page.evaluate(() => {
			const limit = document.documentElement.clientWidth;
			return [...document.querySelectorAll('body *')]
				.filter((el) => {
					// A box past the edge, or text spilling out of a box that is not.
					const spills =
						el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible';
					if (el.getBoundingClientRect().right <= limit + 0.5 && !spills) return false;
					// Inside a scroll region it scrolls there, not the page.
					for (let up = el.parentElement; up; up = up.parentElement) {
						if (getComputedStyle(up).overflowX !== 'visible') return false;
					}
					return true;
				})
				.slice(0, 8)
				.map((el) => {
					const id = el.getAttribute('data-testid');
					return `${el.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ''}.${String(el.className).slice(0, 60)} → ${Math.round(el.getBoundingClientRect().right)}px`;
				});
		});
	}
	expect(fits, `wider than ${page.viewportSize()?.width}px:\n${offenders.join('\n')}`).toBe(true);
}

type Locale = 'en' | 'de';
interface Visit {
	page: Page;
	context: BrowserContext;
	locale: Locale;
}

/** Each row brings a route into its state and proves the long strings are on it. */
const ROUTES: {
	name: string;
	locales?: readonly Locale[];
	narrowest?: boolean;
	visit: (v: Visit) => Promise<void | (() => Promise<void>)>;
}[] = [
	{
		name: 'home',
		locales: ['en', 'de'],
		narrowest: true,
		visit: async ({ page, locale }) => {
			await page.goto(`/${locale}`);
			await expect(page.getByTestId('home-updates')).toBeVisible();
			await expect(page.getByRole('heading', { level: 1 })).toContainText(LONG_NAME);
			await expect(page.getByTestId('home-documents')).toContainText(LONG_TITLE);
		}
	},
	{
		// The operator's title and lead replace the product's (PORTAL-HOME-COPY),
		// and either can be one long word at its limit.
		name: 'home, with the operator’s title and lead',
		locales: ['en', 'de'],
		narrowest: true,
		visit: async ({ page, locale }) => {
			const [stored] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
			const before = parseBranding(stored?.value);
			await setBranding(
				db,
				parseBranding({
					...before,
					homeTitle: { [locale]: LONG_HOME_TITLE },
					homeLead: { [locale]: LONG_HOME_LEAD }
				})
			);
			const undo = async () => {
				await setBranding(db, before);
			};
			try {
				await page.goto(`/${locale}`);
				await expect(page.getByRole('heading', { level: 1 })).toHaveText(LONG_HOME_TITLE);
				await expect(page.getByTestId('home-lead')).toHaveText(LONG_HOME_LEAD.trim());
			} catch (error) {
				await undo();
				throw error;
			}
			return undo;
		}
	},
	{
		name: 'documents',
		locales: ['en', 'de'],
		narrowest: true,
		visit: async ({ page, locale }) => {
			await page.goto(`/${locale}/documents`);
			await expect(page.getByTestId(`document-${seed!.documents.request.slug}`)).toContainText(
				LONG_TITLE
			);
		}
	},
	{
		name: 'documents with a filter',
		visit: async ({ page }) => {
			await page.goto('/en/documents?access=request');
			await expect(page.getByTestId(`document-${seed!.documents.request.slug}`)).toContainText(
				LONG_TITLE
			);
		}
	},
	{
		name: 'security controls',
		visit: async ({ page }) => {
			await page.goto('/en/controls');
			await expect(
				page.getByTestId(`control-${seed!.controlGroups[0]!.controls[0]!.slug}`)
			).toBeVisible();
		}
	},
	{
		name: 'subprocessors',
		visit: async ({ page }) => {
			await page.goto('/en/subprocessors');
			await expect(page.getByTestId(`subprocessor-${seed!.subprocessors[0]!.slug}`)).toBeVisible();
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
			await expect(page.getByTestId(`update-${seed!.updates[0]!.slug}`)).toBeVisible();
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
		name: 'subscribe confirm',
		visit: async ({ page }) => {
			await page.goto('/en/subscribe/confirm?token=none');
			await expect(page.getByTestId('confirm-submit')).toBeVisible();
		}
	},
	{
		name: 'subscribe manage',
		visit: async ({ page }) => {
			await page.goto(`/en/subscribe/manage?token=${manageToken}`);
			await expect(page.getByTestId('manage-unsubscribe')).toBeVisible();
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
			await page.goto('/en/search?q=Auftragsverarbeitung');
			await expect(page.getByTestId('search-results')).toContainText(LONG_TITLE);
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
		narrowest: true,
		visit: async ({ page, locale }) => {
			await page.goto(`/${locale}/request?document=${seed!.documents.request.id}`);
			await expect(page.getByTestId('request-steps')).toBeVisible();
			await expect(page.locator('form[action="?/request"]')).toContainText(LONG_TITLE);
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
			await page.getByLabel('Full name').fill('Overflow Person');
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
			await expect(page.getByTestId('access-download-all')).toBeVisible();
			await expect(page.locator('main')).toContainText(LONG_TITLE);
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
		// The root error page: an address no route matches, outside the portal layout.
		name: 'an address that matches nothing',
		visit: async ({ page }) => {
			const response = await page.goto('/en/this-page-does-not-exist');
			expect(response?.status()).toBe(404);
			await expect(page.getByTestId('root-error')).toBeVisible();
			await expect(page.getByTestId('root-error')).toContainText(LONG_NAME);
		}
	},
	{
		// An empty section answers with the portal's error page (spec §6.1).
		name: 'not found',
		visit: async ({ page }) => {
			const ids = seed!.answers.publicIds;
			const where = inArray(answer.id, ids);
			await db.update(answer).set({ published: false }).where(where);
			const undo = async () => {
				await db.update(answer).set({ published: true }).where(where);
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

const VIEWPORTS = [
	{ width: 390, height: 844, label: '390' },
	// WCAG 1.4.10: 320 CSS pixels is the width reflow is defined at.
	{ width: 320, height: 568, label: '320' }
] as const;

for (const viewport of VIEWPORTS) {
	test.describe(`at ${viewport.width}×${viewport.height}`, () => {
		test.use({ viewport: { width: viewport.width, height: viewport.height } });

		for (const route of ROUTES) {
			if (viewport.label === '320' && !route.narrowest) continue;
			for (const locale of route.locales ?? (['en'] as const)) {
				test(`${route.name} (${locale}) does not scroll sideways`, async ({ page, context }) => {
					const undo = await route.visit({ page, context, locale });
					try {
						await page.evaluate(async () => {
							await document.fonts.ready;
						});
						await expectNoOverflow(page);
					} finally {
						await undo?.();
					}
				});
			}
		}
	});
}
