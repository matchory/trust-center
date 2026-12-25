import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	answer,
	answerTranslation,
	auditEvent,
	requester
} from '../../src/lib/server/db/schema';
import { expectAccessible } from '../helpers/a11y';
import { signInAs } from '../helpers/access';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { awaitHydration } from '../helpers/hydration';
import {
	gateGrantBehind,
	inDays,
	seedAgreement,
	SeededRows,
	seedGrant,
	seedInertGrant,
	seedRequester
} from '../setup/fixtures';
import { expect, test } from './fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const RUN = randomUUID().slice(0, 8);
const SLUG = `restricted-${RUN}`;
const QUESTION = `Wie oft wird geprüft ${RUN}?`;

let db: Db;
let closeDb: () => Promise<void>;
let categoryId: string;
let answerId: string;
let savedSetting: boolean;
const people: string[] = [];
const gate = new SeededRows();

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	savedSetting = await showsRestrictedAnswersSetting.get(db);
	categoryId = await insertAnswerCategory(db, 'restricted');
	const [row] = await db
		.insert(answer)
		.values({ slug: SLUG, tier: 'request', published: true, categoryId })
		.returning({ id: answer.id });
	answerId = row!.id;
	await db.insert(answerTranslation).values({
		answerId,
		locale: 'de',
		question: QUESTION,
		normalized: normalizeQuestion(QUESTION),
		answer: 'Jährlich.'
	});
});

test.afterAll(async () => {
	await showsRestrictedAnswersSetting.set(db, savedSetting);
	await gate.cleanUp(db);
	for (const id of people) {
		await db.delete(accessGrant).where(eq(accessGrant.requesterId, id));
		await db.delete(requester).where(eq(requester.id, id));
	}
	await deleteAnswerCategories(db, [categoryId]);
	await closeDb();
});

test.beforeEach(async () => {
	await showsRestrictedAnswersSetting.set(db, true);
});

async function person(): Promise<string> {
	const id = await seedRequester(db);
	people.push(id);
	return id;
}

async function holder(expiresAt = inDays(30)): Promise<{ requesterId: string; grantId: string }> {
	const requesterId = await person();
	const grantId = await seedGrant(db, { requesterId, expiresAt });
	await setGrantTiers(db, grantId, ['request']);
	return { requesterId, grantId };
}

const views = (requesterId: string) =>
	db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'requester.answers_viewed'), eq(auditEvent.actorId, requesterId))
		);

test('a person with the tier reads the answers, and only opening the page is recorded', async ({
	page,
	context
}) => {
	const { requesterId } = await holder();
	await signInAs(db, context, requesterId, 'de');

	await page.goto('/de/access');
	await awaitHydration(page);
	const loaded: string[] = [];
	page.on('request', (request) => loaded.push(request.url()));
	await page.getByTestId('access-answers-open').hover();
	await page.waitForTimeout(500);
	expect(loaded.filter((url) => url.includes('/access/answers'))).toEqual([]);

	await page.getByTestId('access-answers-open').click();
	await expect(page).toHaveURL(/\/de\/access\/answers$/);
	await page.getByTestId(`answer-${SLUG}`).locator('summary').click();
	await expect(page.getByText('Jährlich.')).toBeVisible();
	await expectAccessible(page);
	expect(await views(requesterId)).toEqual([
		{ meta: { answerCount: 1, locale: 'de', tiers: ['request'] } }
	]);

	const head = await context.request.head('/de/access/answers');
	expect(head.status()).toBe(200);
	const foreign = await context.request.get('/de/access/answers', {
		headers: { 'sec-fetch-site': 'cross-site' },
		maxRedirects: 0
	});
	expect(foreign.status()).toBe(303);
	expect(await views(requesterId)).toHaveLength(1);
});

test('an answer missing in the visitor’s language is labelled as a fallback', async ({
	page,
	context
}) => {
	const { requesterId } = await holder();
	await signInAs(db, context, requesterId, 'en');

	await page.goto('/en/access/answers');
	await expect(page.getByTestId(`answer-${SLUG}`).getByTestId('fallback-notice')).toBeVisible();
});

test('the page alone, asked for without its layouts, is guarded and never stored', async ({
	browser,
	context
}) => {
	const { requesterId } = await holder();
	await signInAs(db, context, requesterId, 'de');
	const pageOnly = '/de/access/answers/__data.json?x-sveltekit-invalidated=0001';

	const covered = await context.request.get(pageOnly);
	expect(await covered.text()).toContain(QUESTION);
	expect(covered.headers()['cache-control']).toContain('no-store');
	const document = await context.request.get('/de/access/answers');
	expect(document.headers()['cache-control']).toContain('no-store');

	const stranger = await browser.newContext();
	const refused = await stranger.request.get(pageOnly);
	expect(await refused.json()).toMatchObject({ type: 'redirect', location: '/de/request' });
	await stranger.close();
});

test('nobody else reads them: ended, waiting, without a session, or with the setting off', async ({
	browser,
	page
}) => {
	const lapsed = await holder(inDays(-1));
	const revoked = await holder();
	await db
		.update(accessGrant)
		.set({ revokedAt: new Date() })
		.where(eq(accessGrant.id, revoked.grantId));
	const waitingId = await person();
	const waitingGrant = await seedInertGrant(db, { requesterId: waitingId, requires: [] });
	await setGrantTiers(db, waitingGrant, ['request']);
	const { templateId } = await seedAgreement(db, {
		slug: `restricted-${RUN}`,
		locales: ['de', 'en']
	});
	gate.templates.push(templateId);
	const gated = await gateGrantBehind(db, { grantId: waitingGrant, templateId });
	gate.grants.push(waitingGrant);
	gate.groups.push(gated.groupId);
	gate.documents.push(gated.documentId);
	gate.categories.push(gated.categoryId);
	const live = await holder();

	async function refused(requesterId: string | null, location: string) {
		const context = await browser.newContext();
		if (requesterId) await signInAs(db, context, requesterId, 'de');
		const response = await context.request.get('/de/access/answers', { maxRedirects: 0 });
		expect(response.status()).toBe(303);
		expect(response.headers().location).toContain(location);
		if (requesterId) {
			const overview = await context.request.get('/de/access');
			expect(overview.status()).toBe(200);
			expect(await overview.text()).not.toContain('access-answers');
			expect(await views(requesterId)).toEqual([]);
		}
		await context.close();
	}

	for (const id of [lapsed.requesterId, revoked.requesterId, waitingId]) {
		await refused(id, '/de/access');
	}
	await refused(null, '/de/request');

	await showsRestrictedAnswersSetting.set(db, false);
	await refused(live.requesterId, '/de/access');

	for (const path of ['/de/faq', `/de/search?q=${RUN}`]) {
		await page.goto(path);
		await expect(page.getByTestId(`answer-${SLUG}`)).toHaveCount(0);
		expect((await page.content()).includes(`Wie oft wird geprüft`)).toBe(false);
	}
});

test('an admin turns it on, and the answer’s editor says who can read it', async ({ page }) => {
	await showsRestrictedAnswersSetting.set(db, false);
	await signInAsAdmin(page);

	await gotoAdmin(page, `/de/admin/faq/${answerId}`);
	await expect(page.getByText('Das Portal zeigt sie nicht')).toBeVisible();

	await gotoAdmin(page, '/de/admin/settings/access');
	await page.getByTestId('access-shows-restricted-answers').check();
	await page.getByTestId('access-save').click();
	await expect(page.getByTestId('access-saved')).toBeVisible();
	expect(await showsRestrictedAnswersSetting.get(db)).toBe(true);

	await gotoAdmin(page, `/de/admin/faq/${answerId}`);
	await expect(page.getByText('Lesen können sie Personen')).toBeVisible();
});
