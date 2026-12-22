import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import { createRule, deleteRule } from '../../src/lib/server/access/rules';
import { createGroup } from '../../src/lib/server/access/groups';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGroup, requester } from '../../src/lib/server/db/schema';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { signInAsApprover } from '../helpers/admin';
import { SeededRows, seedAgreement } from '../setup/fixtures';

/**
 * An `app` spec: it posts only to rows it seeded, and only bodies a shared
 * setting would refuse, so nothing global changes whichever way the guard answers.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
const seeded = new SeededRows();
let requesterId: string;
let ruleId: string;
let groupId: string;
let templateId: string;
let versionId: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const suffix = randomUUID().slice(0, 8);
	const person = await upsertRequester(db, {
		email: `approver-boundary-${suffix}@acme.example`,
		name: 'Boundary Person',
		company: 'Acme',
		locale: 'en'
	});
	requesterId = person.id;
	seeded.requesters.push(requesterId);
	// A pattern no other spec's requester matches.
	ruleId = await createRule(db, {
		pattern: `*.approver-boundary-${suffix}.example`,
		action: 'auto_approve',
		priority: 1,
		requiredLabelId: null,
		note: null,
		tiers: ['request']
	});
	groupId = await createGroup(db, { slug: `approver-boundary-${suffix}`, position: 99 });
	({ templateId, versionId } = await seedAgreement(db, {
		slug: `approver-boundary-${suffix}`,
		locales: ['de', 'en']
	}));
	seeded.templates.push(templateId);
});

test.afterAll(async () => {
	try {
		await deleteRule(db, ruleId);
		await db.delete(accessGroup).where(eq(accessGroup.id, groupId));
		await seeded.cleanUp(db);
		await db.delete(requester).where(eq(requester.id, requesterId));
	} finally {
		await closeDb();
	}
});

/** A native form POST from the console's own origin, so only the role can refuse it. */
async function post(page: Page, path: string, form: Record<string, string>) {
	return page.request.post(path, {
		form,
		headers: { origin: new URL(page.url()).origin },
		maxRedirects: 0
	});
}

async function expectRefused(
	page: Page,
	reads: string[],
	actions: { path: string; form: Record<string, string> }[]
) {
	for (const path of reads) {
		const response = await page.request.get(path, { maxRedirects: 0 });
		expect.soft(response.status(), `GET ${path}`).toBe(403);
	}
	for (const { path, form } of actions) {
		const response = await post(page, path, form);
		expect.soft(response.status(), `POST ${path}`).toBe(403);
	}
}

test('an approver is refused requester erasure by route and by action', async ({ page }) => {
	await signInAsApprover(page);
	const path = `/en/admin/requesters/${requesterId}`;

	await expectRefused(page, [path], [{ path: `${path}?/purge`, form: {} }]);

	const [row] = await db
		.select({ purgedAt: requester.purgedAt })
		.from(requester)
		.where(eq(requester.id, requesterId));
	expect(row?.purgedAt ?? null).toBeNull();
});

test('an approver is refused Settings → Branding by route and by action', async ({ page }) => {
	await signInAsApprover(page);

	await expectRefused(
		page,
		['/en/admin/settings/branding'],
		[
			{ path: '/en/admin/settings/branding?/save', form: { primaryColor: 'not-a-colour' } },
			{ path: '/en/admin/settings/branding?/removeLogo', form: { variant: 'logo' } },
			{ path: '/en/admin/settings/branding?/removeFont', form: { face: 'all' } }
		]
	);
});

test('an approver is refused Settings → Access by route and by action', async ({ page }) => {
	await signInAsApprover(page);

	await expectRefused(
		page,
		['/en/admin/settings/access'],
		[{ path: '/en/admin/settings/access', form: { grantDefaultDays: 'not-a-number' } }]
	);
});

test('an approver is refused access rules by route and by action', async ({ page }) => {
	await signInAsApprover(page);
	const detail = `/en/admin/rules/${ruleId}`;

	await expectRefused(
		page,
		['/en/admin/rules', '/en/admin/rules/new', detail],
		[
			{ path: '/en/admin/rules/new', form: { pattern: 'not a pattern' } },
			{ path: `${detail}?/saveMeta`, form: { pattern: 'not a pattern' } },
			{ path: `${detail}?/remove`, form: {} }
		]
	);
});

test('an approver is refused access groups by route and by action', async ({ page }) => {
	await signInAsApprover(page);
	const detail = `/en/admin/groups/${groupId}`;

	await expectRefused(
		page,
		['/en/admin/groups', detail],
		[
			{ path: '/en/admin/groups?/create', form: {} },
			{ path: '/en/admin/groups?/reorder', form: {} },
			{ path: `${detail}?/save`, form: {} },
			{ path: `${detail}?/remove`, form: {} }
		]
	);
});

test('an approver is refused agreements by route and by action', async ({ page }) => {
	await signInAsApprover(page);
	const detail = `/en/admin/agreements/${templateId}`;
	const version = `${detail}/versions/${versionId}`;

	await expectRefused(
		page,
		['/en/admin/agreements', '/en/admin/agreements/new', detail, version],
		[
			{ path: '/en/admin/agreements/new', form: { name: '' } },
			{ path: `${detail}?/save`, form: {} },
			{ path: `${detail}?/createVersion`, form: {} },
			{ path: `${version}?/save`, form: {} },
			{ path: `${version}?/import`, form: {} },
			{ path: `${version}?/publish`, form: {} },
			{ path: `${version}?/retire`, form: {} }
		]
	);
});
