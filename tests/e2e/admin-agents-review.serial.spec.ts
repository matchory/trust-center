import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthClient,
	oauthGrant,
	pendingAction,
	staffUser
} from '../../src/lib/server/db/schema';
import { createPendingAction } from '../../src/lib/server/ops/pending-create';
import { reviewedTypes, setReviewedTypes } from '../../src/lib/server/ops/review';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';

// Serial: the review setting is global and would make an agent's edit in a parallel spec wait.

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;
let clientId: string;
const grants: string[] = [];

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const url = `https://review-${randomUUID().slice(0, 8)}.example/client.json`;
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
	await setReviewedTypes(db, []);
	if (grants.length > 0) {
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, grants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, grants));
	}
	await db.delete(oauthClient).where(eq(oauthClient.id, clientId));
	await closeDb();
});

test('an admin puts sections under review, and the change is saved and audited', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/agents');
	const panel = page.getByTestId('agents-review');
	await expect(panel.getByTestId('agents-review-controls')).not.toBeChecked();

	await expect(panel.getByTestId('agents-review-controls')).toBeHidden();
	await panel.getByTestId('agents-review-change').click();
	await panel.getByTestId('agents-review-controls').check();
	await panel.getByTestId('agents-review-certifications').check();
	await panel.getByTestId('agents-review-save').click();
	await expect(panel.getByTestId('agents-review-saved')).toBeVisible();
	expect(await reviewedTypes(db)).toEqual(['controls', 'certifications']);

	await gotoAdmin(page, '/en/admin/agents');
	await expect(panel.getByTestId('agents-reviewed').getByRole('listitem')).toHaveText([
		'Controls',
		'Certifications'
	]);
	await panel.getByTestId('agents-review-change').click();
	await expect(panel.getByTestId('agents-review-controls')).toBeChecked();
	await expect(panel.getByTestId('agents-review-answers')).not.toBeChecked();
	const [event] = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'settings.agents.review_set'), eq(auditEvent.subjectId, 'agents'))
		)
		.orderBy(auditEvent.seq)
		.limit(1);
	expect(event?.meta).toEqual({ review: ['controls', 'certifications'] });

	await panel.getByTestId('agents-review-controls').uncheck();
	await panel.getByTestId('agents-review-certifications').uncheck();
	await panel.getByTestId('agents-review-save').click();
	await expect(panel.getByTestId('agents-review-saved')).toBeVisible();
	expect(await reviewedTypes(db)).toEqual([]);
});

test('an approver does not see the setting', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/agents');
	await expect(page.getByTestId('agents-intro')).toBeVisible();
	await expect(page.getByTestId('agents-review')).toHaveCount(0);
});

test('a waiting text change shows the proposed text, as text', async ({ page }) => {
	await signInAsAdmin(page);
	const [me] = await db
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(eq(staffUser.oidcSub, `admin${test.info().parallelIndex}`));
	const [grant] = await db
		.insert(oauthGrant)
		.values({
			staffUserId: me!.id,
			clientId,
			clientHost: 'review.example',
			resource: 'x/mcp',
			consentedRole: 'admin'
		})
		.returning();
	grants.push(grant!.id);
	const text = '<b>Planted</b> claim';
	const pendingId = await createPendingAction(db, {
		grantId: grant!.id,
		operation: 'controls.set_translations',
		input: {
			id: randomUUID(),
			expectedUpdatedAt: new Date().toISOString(),
			translations: { en: { title: 'MFA', description: text } }
		},
		description: 'Change the text of the published control “MFA” in en'
	});
	await gotoAdmin(page, '/en/admin/agents');

	await expect(page.getByTestId(`pending-text-${pendingId}-en-description`)).toHaveText(text);
	await expect(page.getByTestId(`pending-text-${pendingId}-en-title`)).toHaveText('MFA');
});
