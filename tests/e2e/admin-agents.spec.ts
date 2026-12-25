import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createControl } from '../../src/lib/server/content/controls';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	control,
	controlGroup,
	oauthClient,
	oauthGrant,
	pendingAction,
	staffUser
} from '../../src/lib/server/db/schema';
import { createPendingAction } from '../../src/lib/server/ops/pending-create';
import { namedControlGroup } from '../helpers/controls';
import { gotoAdmin, signInAs, submitAndWait } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
let clientId: string;
const grants: string[] = [];
const controls: string[] = [];
const groups: string[] = [];

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const url = `https://agents-${randomUUID().slice(0, 8)}.example/client.json`;
	const [row] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: url,
			host: new URL(url).host,
			metadata: { client_id: url, redirect_uris: ['http://127.0.0.1/callback'] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientId = row!.id;
});

test.afterAll(async () => {
	if (grants.length > 0) {
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, grants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, grants));
	}
	await db.delete(oauthClient).where(eq(oauthClient.id, clientId));
	if (controls.length > 0) await db.delete(control).where(inArray(control.id, controls));
	if (groups.length > 0) await db.delete(controlGroup).where(inArray(controlGroup.id, groups));
	await closeDb();
});

async function signedIn(page: import('@playwright/test').Page, role: 'admin' | 'approver') {
	const account = `${role}${test.info().parallelIndex}`;
	await signInAs(page, account);
	const [row] = await db
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(eq(staffUser.oidcSub, account));
	return row!.id;
}

async function grantFor(
	staffId: string,
	host = `agent-${randomUUID().slice(0, 8)}.example`,
	resource = 'x/mcp',
	extra: Partial<typeof oauthGrant.$inferInsert> = {}
) {
	const [row] = await db
		.insert(oauthGrant)
		.values({
			staffUserId: staffId,
			clientId,
			clientHost: host,
			resource,
			consentedRole: 'admin',
			...extra
		})
		.returning();
	grants.push(row!.id);
	return { id: row!.id, host };
}

async function pendingPublish(grantId: string) {
	const suffix = randomUUID().slice(0, 8);
	const groupId = await namedControlGroup(db, `agents-${suffix}`);
	groups.push(groupId);
	const controlId = await createControl(db, { slug: `agents-${suffix}`, groupId });
	controls.push(controlId);
	const [row] = await db.select().from(control).where(eq(control.id, controlId));
	const pendingId = await createPendingAction(db, {
		grantId,
		operation: 'controls.update',
		input: {
			id: controlId,
			expectedUpdatedAt: row!.updatedAt.toISOString(),
			slug: row!.slug,
			groupId,
			status: row!.status,
			published: true,
			evidence: [],
			ownerStaffId: null,
			reviewIntervalDays: null
		},
		description: `Publish the control ${row!.slug}`
	});
	return { controlId, pendingId };
}

async function published(controlId: string) {
	const [row] = await db
		.select({ published: control.published })
		.from(control)
		.where(eq(control.id, controlId));
	return row!.published;
}

test("the setup banner asks which agent, then shows that agent's steps with the MCP address", async ({
	page,
	baseURL
}) => {
	await signedIn(page, 'approver');
	await gotoAdmin(page, '/en/admin/agents?connect');

	const setup = page.getByTestId('agents-setup');
	await expect(setup.getByTestId('agents-setup-title')).toHaveText('Connect an agent');
	for (const id of ['claude', 'chatgpt', 'gemini', 'copilot', 'other']) {
		await expect(setup.getByTestId(`agents-setup-${id}`)).toBeVisible();
	}

	await setup.getByTestId('agents-setup-claude').click();
	await expect(setup.getByTestId('agents-setup-title')).toHaveText('Connect Claude');
	await expect(setup.getByTestId('agents-setup-title')).toBeFocused();
	await expect(setup.getByTestId('agents-setup-steps').getByRole('listitem')).toHaveCount(4);
	await expect(setup.getByTestId('agents-setup-url')).toHaveText(`${baseURL}/mcp`);

	await setup.getByTestId('agents-setup-back').click();
	await expect(setup.getByTestId('agents-setup-title')).toHaveText('Connect an agent');

	await setup.getByTestId('agents-setup-gemini').click();
	await expect(setup.getByTestId('agents-setup-title')).toHaveText('Connect Gemini Enterprise');
	await expect(setup.getByTestId('agents-setup-steps').getByRole('listitem')).toHaveCount(4);
	await expect(setup.getByTestId('agents-setup-redirect')).toHaveText(
		'https://vertexaisearch.cloud.google.com/oauth-redirect'
	);
	await expect(setup.getByTestId('agents-setup-authorize')).toHaveText(
		`${baseURL}/auth/oauth/authorize`
	);
	await expect(setup.getByTestId('agents-setup-token')).toHaveText(`${baseURL}/auth/oauth/token`);

	await setup.getByTestId('agents-setup-back').click();
	await setup.getByTestId('agents-setup-copilot').click();
	await expect(setup.getByTestId('agents-setup-steps').getByRole('listitem')).toHaveCount(5);
	await expect(setup.getByTestId('agents-setup-steps')).toContainText(
		'Enter the token address as the refresh URL too.'
	);

	await setup.getByTestId('agents-setup-back').click();
	await setup.getByTestId('agents-setup-other').click();
	await expect(setup).toContainText('an administrator registers a client');
});

test('a person sees their grants (host, since, last used) and revokes one', async ({ page }) => {
	const me = await signedIn(page, 'approver');
	const grant = await grantFor(me);
	await gotoAdmin(page, '/en/admin/agents');

	const row = page.getByTestId(`agent-grant-${grant.id}`);
	await expect(row).toContainText(grant.host);
	await expect(row).toContainText('never used');

	await row.getByTestId(`agent-revoke-${grant.id}`).click();
	await expect(row).toContainText(
		`${grant.host} loses this connection at once. You can connect it again whenever you like`
	);
	await submitAndWait(page, `agent-revoke-${grant.id}-confirm`, '?/revoke');
	await expect(page.getByTestId(`agent-grant-${grant.id}`)).toHaveCount(0);
	const [after] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, grant.id));
	expect(after!.revokedAt).not.toBeNull();
});

test('the setup steps make way for connected agents, and open on request', async ({ page }) => {
	const me = await signedIn(page, 'approver');
	await grantFor(me);
	await gotoAdmin(page, '/en/admin/agents');
	await expect(page.getByTestId('agents-connect')).toBeVisible();
	await expect(page.getByTestId('agents-setup')).toHaveCount(0);

	await page.getByTestId('agents-connect').click();
	await expect(page.getByTestId('agents-setup')).toBeVisible();
	await page.getByTestId('agents-setup-close').click();
	await expect(page.getByTestId('agents-connect')).toBeVisible();
	await expect(page.getByTestId('agents-setup')).toHaveCount(0);
});

test('a client connected to both resources shows which row is which', async ({ page }) => {
	const me = await signedIn(page, 'approver');
	const host = `agent-${randomUUID().slice(0, 8)}.example`;
	const mcp = await grantFor(me, host, 'x/mcp');
	const api = await grantFor(me, host, 'x/api/v2');
	await gotoAdmin(page, '/en/admin/agents');

	await expect(page.getByTestId(`agent-resource-${mcp.id}`)).toHaveText('MCP server');
	await expect(page.getByTestId(`agent-resource-${api.id}`)).toHaveText('JSON API');
});

test('each connection shows the role it acts with', async ({ page }) => {
	const me = await signedIn(page, 'approver');
	const grant = await grantFor(me);
	await gotoAdmin(page, '/en/admin/agents');

	await expect(page.getByTestId(`agent-role-${grant.id}`)).toHaveText('acts as Approver');
});

test("an admin sees every person's grants", async ({ page }) => {
	const [someone] = await db
		.insert(staffUser)
		.values({
			oidcSub: `agents-${randomUUID()}`,
			email: `agents-${randomUUID().slice(0, 8)}@matchory.example`,
			name: 'Someone Else',
			role: 'approver'
		})
		.returning();
	try {
		const theirs = await grantFor(someone!.id);
		await signedIn(page, 'admin');
		await gotoAdmin(page, '/en/admin/agents');

		await expect(page.getByTestId(`agent-grant-${theirs.id}`)).toContainText('Someone Else');
	} finally {
		await db.delete(oauthGrant).where(eq(oauthGrant.staffUserId, someone!.id));
		await db.delete(staffUser).where(eq(staffUser.id, someone!.id));
	}
});

test("an approver cannot revoke another person's grant", async ({ page }) => {
	const me = await signedIn(page, 'approver');
	const [someone] = await db
		.insert(staffUser)
		.values({
			oidcSub: `agents-${randomUUID()}`,
			email: `agents-${randomUUID().slice(0, 8)}@matchory.example`,
			name: 'Someone Else',
			role: 'approver'
		})
		.returning();
	try {
		const theirs = await grantFor(someone!.id);
		const mine = await grantFor(me);
		await gotoAdmin(page, '/en/admin/agents');
		await expect(page.getByTestId(`agent-grant-${mine.id}`)).toBeVisible();
		await expect(page.getByTestId(`agent-grant-${theirs.id}`)).toHaveCount(0);

		const response = await page.request.post('/en/admin/agents?/revoke', {
			form: { grantId: theirs.id },
			headers: { origin: new URL(page.url()).origin }
		});
		expect(response.status()).toBe(403);
		const [after] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, theirs.id));
		expect(after!.revokedAt).toBeNull();
	} finally {
		await db.delete(oauthGrant).where(eq(oauthGrant.staffUserId, someone!.id));
		await db.delete(staffUser).where(eq(staffUser.id, someone!.id));
	}
});

test('a pending publish is confirmed from the page and the control is published', async ({
	page
}) => {
	const me = await signedIn(page, 'approver');
	const grant = await grantFor(me);
	const { controlId, pendingId } = await pendingPublish(grant.id);
	await gotoAdmin(page, '/en/admin/agents');

	const row = page.getByTestId(`pending-${pendingId}`);
	await expect(row).toContainText('Publish the control');
	await expect(row).toContainText(grant.host);
	await row.getByTestId(`pending-confirm-${pendingId}`).click();

	await expect(page.getByTestId(`pending-${pendingId}`)).toHaveCount(0);
	expect(await published(controlId)).toBe(true);
});

test('rejecting a pending action leaves the control unpublished', async ({ page }) => {
	const me = await signedIn(page, 'approver');
	const grant = await grantFor(me);
	const { controlId, pendingId } = await pendingPublish(grant.id);
	await gotoAdmin(page, '/en/admin/agents');

	await page.getByTestId(`pending-reject-${pendingId}`).click();

	await expect(page.getByTestId(`pending-${pendingId}`)).toHaveCount(0);
	expect(await published(controlId)).toBe(false);
	const [row] = await db.select().from(pendingAction).where(eq(pendingAction.id, pendingId));
	expect(row!.outcome).toBe('rejected');
});

test('the console names the agents page in its navigation', async ({ page }) => {
	await signedIn(page, 'approver');
	await gotoAdmin(page, '/en/admin');
	await expect(page.getByRole('link', { name: 'Agents' })).toHaveAttribute(
		'href',
		'/en/admin/agents'
	);
});

const ISSUER = 'https://identity.anthropic.com/issuers/e2e-workspace';

test('an automatically connected grant says so, and a revoked one can be allowed again', async ({
	page
}) => {
	const me = await signedIn(page, 'approver');
	const live = await grantFor(me, undefined, 'x/mcp', { issuer: ISSUER });
	const blocked = await grantFor(me, undefined, 'x/api/v2', {
		issuer: ISSUER,
		revokedAt: new Date(),
		revokedByStaffId: me
	});
	await gotoAdmin(page, '/en/admin/agents');

	await expect(page.getByTestId(`agent-issuer-${live.id}`)).toContainText(
		"Connected automatically by your organisation's Claude workspace"
	);
	await expect(page.getByTestId(`agent-issuer-${live.id}`)).toContainText('e2e-workspace');
	await expect(page.getByTestId(`agent-grant-${blocked.id}`)).toHaveCount(0);

	const row = page.getByTestId(`agent-blocked-${blocked.id}`);
	await expect(row).toBeHidden();
	await page.getByTestId('agents-blocked').locator('summary').click();
	await expect(row).toContainText(blocked.host);
	await row.getByTestId(`agent-reallow-${blocked.id}`).click();
	// Waited for, since the row's absence alone holds before the response has landed.
	await expect
		.poll(async () => {
			const [after] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, blocked.id));
			return after!.reallowedAt !== null;
		})
		.toBe(true);
	await expect(page.getByTestId(`agent-blocked-${blocked.id}`)).toHaveCount(0);
	const events = await db
		.select()
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'oauth_grant.reallowed'), eq(auditEvent.subjectId, blocked.id))
		);
	expect(events).toHaveLength(1);
});

test('a block the person did not make says an admin must allow it again', async ({
	page,
	browser
}) => {
	const me = await signedIn(page, 'approver');
	const blocked = await grantFor(me, undefined, 'y/mcp', {
		issuer: ISSUER,
		revokedAt: new Date(),
		revokedReason: 'scim_deactivated'
	});
	await gotoAdmin(page, '/en/admin/agents');

	const row = page.getByTestId(`agent-blocked-${blocked.id}`);
	await expect(row.getByTestId(`agent-reallow-admin-only-${blocked.id}`)).toHaveText(
		'You did not disconnect this, so only an admin can allow it again.'
	);
	await expect(row.getByTestId(`agent-reallow-${blocked.id}`)).toHaveCount(0);

	// A context made here gets none of the project's options, so the origin is passed on.
	const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
	try {
		const admin = await context.newPage();
		await signedIn(admin, 'admin');
		await gotoAdmin(admin, '/en/admin/agents');
		await admin.getByTestId('agents-blocked').locator('summary').click();
		await expect(
			admin.getByTestId(`agent-blocked-${blocked.id}`).getByTestId(`agent-reallow-${blocked.id}`)
		).toBeVisible();
	} finally {
		await context.close();
	}
});
