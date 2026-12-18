import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { eq, inArray, like } from 'drizzle-orm';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	answer,
	controlEvidence,
	outboundEmail,
	subprocessor,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import { subscribe } from '../../src/lib/server/subscriptions';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import {
	cleanupPortal,
	cleanupPostureStatements,
	seedPortal,
	seedPostureStatements,
	type PortalSeed
} from '../helpers/portal';
import { applyFixtureTheme, resetTheme } from '../helpers/theme';
import { seedManageToken } from '../helpers/db';

/**
 * Not a test: the portal's capture pass for the screenshot comparison against
 * docs/design/portal/P1–P4 (spec §10), run on demand with SHOTS=1. Every portal
 * page and state, at 1440×900 and 390×844, in both locales, both schemes and
 * both themes, under `screenshots/portal/sweep/` (git-ignored).
 *
 * Serial because it applies the fixture theme, which is global. The capture
 * blocks the earlier portal specs carry stay where they are: each photographs
 * the one surface its task built, and this pass is the whole portal at once.
 */
test.skip(!process.env.SHOTS, 'a capture harness, not an assertion — set SHOTS=1 to run it');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const THEMES = ['default', 'fixture'] as const;
const SCHEMES = ['light', 'dark'] as const;
const LOCALES = ['en', 'de'] as const;
const WIDTHS = [
	[1440, 900],
	[390, 844]
] as const;
type Locale = (typeof LOCALES)[number];

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;
let postureIds: string[] = [];
let holder: AccessSeed | undefined;
let nobody: AccessSeed | undefined;

const RUN = randomUUID().slice(0, 8);
let issued = 0;
// Realistic-looking, because the address is printed on the confirmation page
// and a 60-character fixture address would be compared against P3's.
const address = (kind: string) => `j.moreau+${RUN}-${kind}-${issued++}@acme.example`;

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
		await db.delete(subscription).where(like(subscription.email, `j.moreau+${RUN}-%`));
		await db.delete(accessRequest).where(like(accessRequest.submittedEmail, `j.moreau+${RUN}-%`));
		await db.delete(outboundEmail).where(like(outboundEmail.to, `j.moreau+${RUN}-%`));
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

async function confirmedSubscription(locale: Locale): Promise<string> {
	const token = `shots-manage-${randomUUID()}`;
	const [row] = await db
		.insert(subscription)
		.values({
			email: address('manage'),
			locale,
			confirmedAt: new Date(),
			lastNotifiedAt: new Date()
		})
		.returning({ id: subscription.id });
	await db.insert(subscriptionTopic).values({ subscriptionId: row!.id, topic: 'document' });
	await seedManageToken(db, row!.id, token);
	return token;
}

interface Visit {
	page: Page;
	context: BrowserContext;
	locale: Locale;
}

/** Each state, reached with selectors that hold in both locales. */
const STATES: [name: string, visit: (v: Visit) => Promise<void | (() => Promise<void>)>][] = [
	[
		'home', // P1
		async ({ page, locale }) => {
			await page.goto(`/${locale}`);
			await expect(page.getByTestId('home-updates')).toBeVisible();
		}
	],
	[
		'documents',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/documents`);
			await expect(page.getByTestId(`document-${seed!.documents.public.slug}`)).toBeVisible();
		}
	],
	[
		'documents-filter',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/documents?access=request&access=nda`);
			await expect(page.getByTestId(`document-${seed!.documents.nda.slug}`)).toBeVisible();
		}
	],
	[
		'controls',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/controls`);
			await expect(
				page.getByTestId(`control-${seed!.controlGroups[1]!.controls[0]!.slug}`)
			).toBeVisible();
		}
	],
	[
		'subprocessors',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subprocessors`);
			await expect(page.getByTestId('subprocessors-former')).toBeVisible();
		}
	],
	[
		'questions',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/faq#question-${seed!.answers.publicSlugs[1]}`);
			await expect(page.locator('details[open]')).toHaveCount(1);
		}
	],
	[
		'updates',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/updates`);
			await expect(page.getByTestId(`update-${seed!.updates[3]!.slug}`)).toBeVisible();
		}
	],
	[
		'subscribe',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe`);
			await expect(page.getByTestId('subscribe-submit')).toBeVisible();
		}
	],
	[
		'subscribe-refused',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe`);
			await page.locator('form').evaluate((form) => ((form as HTMLFormElement).noValidate = true));
			await page.getByTestId('subscribe-email').fill('not-an-email');
			await page.getByTestId('subscribe-submit').click();
			await expect(page.getByTestId('subscribe-email')).toHaveAttribute('aria-invalid', 'true');
		}
	],
	[
		'subscribe-submitted',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe`);
			await page.getByTestId('subscribe-email').fill(address('subscribe'));
			await page.getByTestId('subscribe-submit').click();
			await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
		}
	],
	[
		'subscribe-confirm',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe/confirm?token=none`);
			await expect(page.getByTestId('confirm-submit')).toBeVisible();
		}
	],
	[
		'subscribe-confirm-expired',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe/confirm?token=none`);
			await page.getByTestId('confirm-submit').click();
			await expect(page.getByTestId('confirm-expired')).toBeVisible();
		}
	],
	[
		'subscribe-confirm-done',
		async ({ page, locale }) => {
			const pending = await subscribe(db, {
				email: address('confirm'),
				locale,
				topics: ['document'],
				ttlMinutes: 60
			});
			if (pending.kind !== 'created') throw new Error('expected a new subscription');
			await page.goto(`/${locale}/subscribe/confirm?token=${pending.confirmToken}`);
			await page.getByTestId('confirm-submit').click();
			await expect(page.getByTestId('confirm-done')).toBeVisible();
		}
	],
	[
		'subscribe-manage',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe/manage?token=${await confirmedSubscription(locale)}`);
			await expect(page.getByTestId('manage-unsubscribe')).toBeVisible();
		}
	],
	[
		'subscribe-manage-gone',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/subscribe/manage?token=${await confirmedSubscription(locale)}`);
			await page.getByTestId('manage-unsubscribe').click();
			await expect(page.getByTestId('manage-gone')).toBeVisible();
		}
	],
	[
		'search',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/search`);
			await expect(page.getByTestId('search-intro')).toBeVisible();
		}
	],
	[
		'search-results',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/search?q=penetr`);
			await expect(page.getByTestId('search-results')).toBeVisible();
		}
	],
	[
		'search-empty',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/search?q=zzzznomatch`);
			await expect(page.getByTestId('search-empty')).toBeVisible();
		}
	],
	[
		'request', // P2
		async ({ page, locale }) => {
			await page.goto(`/${locale}/request?document=${seed!.documents.request.id}`);
			await expect(page.getByTestId('request-steps')).toBeVisible();
		}
	],
	[
		'request-refused',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/request`);
			await page.locator('form[action="?/request"]').evaluate((form) => {
				(form as HTMLFormElement).noValidate = true;
			});
			await page.getByTestId('request-email').fill('not-an-email');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-email')).toHaveAttribute('aria-invalid', 'true');
		}
	],
	[
		'request-submitted', // P3
		async ({ page, locale }) => {
			await page.goto(`/${locale}/request?document=${seed!.documents.request.id}`);
			await page.getByTestId('request-email').fill(address('request'));
			await page.fill('input[name="name"]', 'Julie Moreau');
			await page.fill('input[name="company"]', 'Acme Industrie SA');
			await page.getByTestId('request-submit').click();
			await expect(page.getByTestId('request-submitted')).toBeVisible();
		}
	],
	[
		'request-lapsed',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/request?resume=1`);
			await expect(page.getByTestId('resume-notice')).toBeVisible();
		}
	],
	[
		'request-resume-sent',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/request#resume`);
			await page.getByTestId('resume-email').fill(address('resume'));
			await page.getByTestId('resume-send').click();
			await expect(page.getByTestId('resume-submitted')).toBeVisible();
		}
	],
	[
		'verify',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/access/verify?token=none`);
			await expect(page.getByTestId('verify-confirm')).toBeVisible();
		}
	],
	[
		'verify-failed',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/access/verify?token=none`);
			await page.getByTestId('verify-confirm').click();
			await expect(page.getByTestId('verify-failed')).toBeVisible();
		}
	],
	[
		'access', // P4
		async ({ page, context, locale }) => {
			await signInAs(db, context, holder!.requesterId, locale);
			await page.goto(`/${locale}/access`);
			await expect(page.getByTestId('access-download-all')).toBeVisible();
		}
	],
	[
		'access-nothing',
		async ({ page, context, locale }) => {
			await signInAs(db, context, nobody!.requesterId, locale);
			await page.goto(`/${locale}/access`);
			await expect(page.getByTestId('access-nothing')).toBeVisible();
		}
	],
	[
		'agreements',
		async ({ page, context, locale }) => {
			await signInAs(db, context, holder!.requesterId, locale);
			await page.goto(`/${locale}/access/agreements`);
			await expect(page.getByTestId(`agreement-${holder!.agreementSlug}`)).toBeVisible();
		}
	],
	[
		'agreement',
		async ({ page, context, locale }) => {
			await signInAs(db, context, holder!.requesterId, locale);
			await page.goto(`/${locale}/access/agreements/${holder!.templateId}`);
			await expect(page.getByTestId('agreement-body')).toBeVisible();
		}
	],
	[
		'unknown-url',
		async ({ page, locale }) => {
			await page.goto(`/${locale}/this-page-does-not-exist`);
			await expect(page.getByTestId('root-error')).toBeVisible();
		}
	],
	[
		'not-found',
		async ({ page, locale }) => {
			const ids = seed!.answers.publicIds;
			await db.update(answer).set({ published: false }).where(inArray(answer.id, ids));
			await page.goto(`/${locale}/faq`);
			await expect(page.getByTestId('portal-error')).toBeVisible();
			return async () => {
				await db.update(answer).set({ published: true }).where(inArray(answer.id, ids));
			};
		}
	]
];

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

		for (const locale of LOCALES) {
			for (const scheme of SCHEMES) {
				test(`photograph the portal (${locale}, ${scheme})`, async ({ page, context }) => {
					test.setTimeout(5 * 60 * 1000);
					page.setDefaultTimeout(15_000);
					await page.emulateMedia({ colorScheme: scheme });

					for (const [name, visit] of STATES) {
						await context.clearCookies();
						// Reached once at the wide size and photographed at both, so a state
						// that needs a submission spends one, not one per width.
						await page.setViewportSize({ width: WIDTHS[0][0], height: WIDTHS[0][1] });
						const undo = await visit({ page, context, locale });
						try {
							for (const [width, height] of WIDTHS) {
								await page.setViewportSize({ width, height });
								// A state reached by a submission can leave the page scrolled, and a
								// full-page capture after a resize then starts part-way down.
								await page.evaluate(async () => {
									window.scrollTo(0, 0);
									await document.fonts.ready;
								});
								const dir = `screenshots/portal/sweep/${theme}-${scheme}-${width}-${locale}`;
								await mkdir(dir, { recursive: true });
								await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
							}
						} finally {
							await undo?.();
						}
					}
				});
			}
		}
	});
}
