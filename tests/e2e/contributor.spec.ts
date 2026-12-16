import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import { createAnswer, setAnswerTranslation } from '../../src/lib/server/content/answers';
import { createDb, type Db } from '../../src/lib/server/db';
import { oauthClient, oauthGrant, pendingAction, staffUser } from '../../src/lib/server/db/schema';
import { createPendingAction } from '../../src/lib/server/ops/pending';
import { CONTRIBUTOR_ROUTE_IDS } from '../../src/lib/server/auth/contributor-routes';
import { gotoAdmin, signInAsApprover, signInAsContributor } from '../helpers/admin';
import { adminRouteIds } from '../helpers/admin-routes';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

/**
 * The contributor role (M2.1): the library and their own agents, and no other
 * console route, by default. An `app` spec, not a serial one: it seeds one
 * answer of its own and asserts nothing about what else the portal holds.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
let categoryId: string;
let answerId: string;
let clientId: string;
// A word nothing else in the library holds, so a search for it can only
// find this file's answer.
const word = `zorbex${randomUUID().slice(0, 8)}`;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	categoryId = await insertAnswerCategory(db, 'contributor');
	answerId = await createAnswer(db, {
		slug: `contributor-${randomUUID().slice(0, 8)}`,
		categoryId,
		published: true,
		tier: 'request'
	});
	for (const locale of ['de', 'en']) {
		await setAnswerTranslation(db, answerId, locale, {
			question: `How are ${word} keys rotated?`,
			answer: 'Every ninety days.'
		});
	}
	const url = `https://contributor-${randomUUID().slice(0, 8)}.example/client.json`;
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: url,
			host: new URL(url).host,
			metadata: { client_id: url, redirect_uris: ['http://127.0.0.1/callback'] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientId = client!.id;
});

test.afterAll(async () => {
	try {
		const grants = await db
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(eq(oauthGrant.clientId, clientId));
		if (grants.length > 0) {
			const ids = grants.map(({ id }) => id);
			await db.delete(pendingAction).where(inArray(pendingAction.grantId, ids));
			await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
		}
		await db.delete(oauthClient).where(eq(oauthClient.id, clientId));
		await deleteAnswerCategories(db, [categoryId]);
	} finally {
		await closeDb();
	}
});

/** The console routes the gate must refuse: all but the allow-list and `/admin`. */
function refusedRoutes() {
	return adminRouteIds().filter(({ routeId }) => !CONTRIBUTOR_ROUTE_IDS.has(routeId));
}

/**
 * The console layout's `openRequests` from a `__data.json` answer. SvelteKit
 * sends each node flattened by devalue: the node's first entry maps each key
 * to the index of its value, and `null` is stored as itself.
 */
async function openRequestsIn(page: Page): Promise<unknown> {
	const response = await page.request.get('/en/admin/library/__data.json');
	expect(response.status()).toBe(200);
	const body = (await response.json()) as { nodes: ({ data?: unknown[] } | null)[] };
	for (const node of body.nodes) {
		const data = node?.data;
		const keys = data?.[0] as Record<string, number> | undefined;
		if (keys && 'openRequests' in keys) return data![keys.openRequests!];
	}
	throw new Error('no node carries openRequests');
}

test('lands on the library after signing in', async ({ page }) => {
	await signInAsContributor(page);

	expect(page.url()).toMatch(/\/admin\/library$/);
	await expect(page.getByTestId('library')).toBeVisible();
});

// The GET and POST halves are separate cases so that a gate refusing one
// method cannot hide one that lets the other through; soft, so a failure names
// every route that answered, not only the first.
test('reaches no other console route by GET', async ({ page }) => {
	await signInAsContributor(page);

	const response = await page.request.get('/en/admin', { maxRedirects: 0 });
	expect(response.status()).toBe(303);
	expect(response.headers()['location']).toBe('/en/admin/library');

	// Each request is independent of the others, so they go out together.
	await Promise.all(
		refusedRoutes()
			.filter(({ routeId }) => routeId !== '/(admin)/admin')
			.map(async ({ path }) => {
				const refused = await page.request.get(path, { maxRedirects: 0 });
				expect.soft(refused.status(), `GET ${path}`).toBe(403);
			})
	);
});

// With the browser's own Origin: without one the hook's cross-site form check
// answers 403 before the contributor gate is reached, which would prove
// nothing about the gate.
test('reaches no other console route by POST', async ({ page }) => {
	await signInAsContributor(page);
	const origin = new URL(page.url()).origin;

	await Promise.all(
		refusedRoutes().map(async ({ path }) => {
			const refused = await page.request.post(path, {
				form: {},
				headers: { origin },
				maxRedirects: 0
			});
			expect.soft(refused.status(), `POST ${path}`).toBe(403);
		})
	);
});

test('is refused on a percent-escaped path', async ({ page }) => {
	await signInAsContributor(page);

	const response = await page.request.get('/en/admin/%72equests', { maxRedirects: 0 });
	expect(response.status()).toBe(403);
});

test('searches the library', async ({ page }) => {
	await signInAsContributor(page);
	await gotoAdmin(page, '/en/admin/library');

	await page.getByTestId('library-q').fill(word);
	await page.getByTestId('library-submit').click();

	await expect(page).toHaveURL(new RegExp(`[?&]q=${word}`));
	await expect(page.getByTestId('library-matches')).toBeVisible();
	await expect(page.getByTestId(`library-answer-${answerId}`)).toContainText(word);
});

test('carries no request count in its page data', async ({ page }) => {
	await signInAsContributor(page);

	expect(await openRequestsIn(page)).toBeNull();
});

// The positive control for the case above: the same read finds the count for
// an approver, so a null there is the role and not a parse that finds nothing.
test("an approver's page data carries the request count", async ({ page }) => {
	await signInAsApprover(page);

	expect(typeof (await openRequestsIn(page))).toBe('number');
});

test('sees only Library and Agents in the nav', async ({ page }) => {
	await signInAsContributor(page);
	// In English for the names below; sign-in negotiates the locale.
	await gotoAdmin(page, '/en/admin/library');
	await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

	await expect(page.getByTestId('admin-nav-library')).toBeVisible();
	await expect(page.getByTestId('admin-nav-agents')).toBeVisible();
	await expect(page.getByTestId('admin-nav-requests')).toHaveCount(0);
	await expect(
		page.getByRole('navigation', { name: 'Administration' }).getByRole('link')
	).toHaveCount(2);
});

test('switches the theme', async ({ page }) => {
	await signInAsContributor(page);

	const response = await page.request.post('/admin/theme', {
		form: { theme: 'dark', returnTo: '/en/admin/library' },
		headers: { origin: new URL(page.url()).origin },
		maxRedirects: 0
	});
	expect(response.status()).toBe(303);
	expect(response.headers()['location']).toBe('/en/admin/library');
});

test('is not promised that publishing waits for them on the agents page', async ({ page }) => {
	await signInAsContributor(page);
	await gotoAdmin(page, '/en/admin/agents');
	// The intro first: an absence alone passes on a page still loading.
	await expect(page.getByTestId('agents-intro')).toContainText('An agent acts in your name');
	await expect(page.getByTestId('agents-intro-confirm')).toHaveCount(0);
});

test("an approver's agents page still says publishing waits for them", async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/agents');
	await expect(page.getByTestId('agents-intro-confirm')).toBeVisible();
});

test('sees only their own agents', async ({ page }) => {
	await signInAsContributor(page);
	const [me] = await db
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(eq(staffUser.oidcSub, `contributor${test.info().parallelIndex}`));
	const [someone] = await db
		.insert(staffUser)
		.values({
			oidcSub: `contributor-other-${randomUUID()}`,
			email: `contributor-${randomUUID().slice(0, 8)}@matchory.example`,
			name: 'Someone Else',
			role: 'approver'
		})
		.returning();
	try {
		const grant = async (staffUserId: string, consentedRole: 'approver' | 'contributor') => {
			const [row] = await db
				.insert(oauthGrant)
				.values({
					staffUserId,
					clientId,
					clientHost: `agent-${randomUUID().slice(0, 8)}.example`,
					resource: 'x/mcp',
					consentedRole
				})
				.returning();
			const pendingId = await createPendingAction(db, {
				grantId: row!.id,
				operation: 'controls.update',
				input: {},
				description: `Publish a control for ${row!.clientHost}`
			});
			return { id: row!.id, pendingId };
		};
		const mine = await grant(me!.id, 'contributor');
		const theirs = await grant(someone!.id, 'approver');

		await gotoAdmin(page, '/en/admin/agents');
		// Their own first, so the page has rendered before the other's absence
		// is asserted (an absence alone passes on a page still loading).
		await expect(page.getByTestId(`agent-grant-${mine.id}`)).toBeVisible();
		await expect(page.getByTestId(`pending-${mine.pendingId}`)).toBeVisible();
		await expect(page.getByTestId(`agent-grant-${theirs.id}`)).toHaveCount(0);
		await expect(page.getByTestId(`pending-${theirs.pendingId}`)).toHaveCount(0);
	} finally {
		const theirs = await db
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(eq(oauthGrant.staffUserId, someone!.id));
		if (theirs.length > 0) {
			const ids = theirs.map(({ id }) => id);
			await db.delete(pendingAction).where(inArray(pendingAction.grantId, ids));
			await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
		}
		await db.delete(staffUser).where(eq(staffUser.id, someone!.id));
	}
});

// The role is read from `staff_user` on every request, not carried by the
// session: a person demoted at sign-in is refused on the very next request.
// The row is written here rather than by a second sign-in through another
// group, which the dev IdP's fixed accounts cannot do; restored afterwards, and
// rewritten by the next sign-in in any case.
test('an approver demoted to contributor loses approver routes on the next request', async ({
	page
}) => {
	await signInAsApprover(page);
	const sub = `approver${test.info().parallelIndex}`;
	const before = await page.request.get('/en/admin/requests', { maxRedirects: 0 });
	expect(before.status()).toBe(200);

	await db.update(staffUser).set({ role: 'contributor' }).where(eq(staffUser.oidcSub, sub));
	try {
		const after = await page.request.get('/en/admin/requests', { maxRedirects: 0 });
		expect(after.status()).toBe(403);
	} finally {
		await db.update(staffUser).set({ role: 'approver' }).where(eq(staffUser.oidcSub, sub));
	}
});
