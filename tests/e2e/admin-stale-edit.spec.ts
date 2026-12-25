import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createControl, createControlGroup } from '../../src/lib/server/content/controls';
import {
	createCategory,
	createDocument,
	setCategoryTranslation
} from '../../src/lib/server/content/documents';
import { createUpdate } from '../../src/lib/server/content/updates';
import { createDb } from '../../src/lib/server/db';
import {
	accessRule,
	control,
	controlGroup,
	document,
	documentCategory,
	servicePrincipal,
	staffUser,
	updatePost
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

test('saving a control that changed since the page loaded says so and writes nothing', async ({
	page
}) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const suffix = randomUUID().slice(0, 8);
	const groupId = await createControlGroup(db, { slug: `stale-${suffix}` });
	const controlId = await createControl(db, { slug: `stale-${suffix}`, groupId });
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/controls/${controlId}`);

		await db
			.update(control)
			.set({ status: 'in_progress', updatedAt: new Date(Date.now() + 60_000) })
			.where(eq(control.id, controlId));

		await page.getByTestId('control-status-implemented').click();
		await page.getByTestId('save-bar-save').click();

		await expect(page.getByTestId('stale-edit')).toHaveText(
			'This was changed after you opened it, so your changes were not saved. Reload to see the current version.'
		);
		const [row] = await db
			.select({ status: control.status })
			.from(control)
			.where(eq(control.id, controlId));
		expect(row?.status).toBe('in_progress');
	} finally {
		await db.delete(control).where(eq(control.id, controlId));
		await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
		await close();
	}
});

test('saving an update that changed since the page loaded says so and writes nothing', async ({
	page
}) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const slug = `stale-upd-${randomUUID().slice(0, 8)}`;
	const postId = await createUpdate(db, { slug, kind: 'advisory' });
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/updates/${postId}`);

		await db
			.update(updatePost)
			.set({ kind: 'document', updatedAt: new Date(Date.now() + 60_000) })
			.where(eq(updatePost.id, postId));

		await page.getByTestId('address-edit').click();
		await page.locator('input[name="slug"]').fill(`${slug}-mine`);
		await page.getByTestId('save-bar-save').click();

		await expect(page.getByTestId('stale-edit')).toHaveText(
			'This was changed after you opened it, so your changes were not saved. Reload to see the current version.'
		);
		const [row] = await db
			.select({ slug: updatePost.slug, kind: updatePost.kind })
			.from(updatePost)
			.where(eq(updatePost.id, postId));
		expect(row).toEqual({ slug, kind: 'document' });
	} finally {
		await db.delete(updatePost).where(eq(updatePost.id, postId));
		await close();
	}
});

test('a publish clicked while a save is still in flight waits for it, then publishes', async ({
	page
}) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const suffix = randomUUID().slice(0, 8);
	const categoryId = await createCategory(db, { slug: `inflight-${suffix}` });
	// Named, or the published document would not be listed.
	await setCategoryTranslation(db, categoryId, 'de', { name: `Im Flug ${suffix}` });
	const documentId = await createDocument(db, { slug: `inflight-${suffix}`, categoryId });
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/documents/${documentId}`);
		await expect(page.getByTestId('editor-state')).toHaveText('Draft');

		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) => url.search.startsWith('?/save'),
			async (route) => {
				await held;
				await route.continue();
			}
		);

		await page.getByTestId('locale-tab-de').click();
		await page.getByTestId('translation-title-de').fill(`Im Flug ${suffix}`);
		await page.getByTestId('locale-tab-en').click();
		await page.getByTestId('translation-title-en').fill(`In flight ${suffix}`);
		await page.getByTestId('save-bar-save').click();

		const publish = page.getByTestId('publish-toggle');
		await expect(publish).toBeDisabled();

		// Not awaited: Playwright holds a click on an `aria-disabled` button until the reload enables
		// it.
		const clicked = publish.click();
		release();
		await clicked;

		await expect(page.getByTestId('editor-state')).toHaveText('Published');
		await expect(page.getByTestId('translation-title-en')).toHaveValue(`In flight ${suffix}`);

		const [row] = await db
			.select({ status: document.status })
			.from(document)
			.where(eq(document.id, documentId));
		expect(row?.status).toBe('published');
	} finally {
		await db.delete(document).where(eq(document.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
		await close();
	}
});

test('a rule that changed since the page loaded is neither saved nor deleted', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const [rule] = await db
		.insert(accessRule)
		.values({ pattern: `stale-${randomUUID().slice(0, 8)}.example`, action: 'review' })
		.returning({ id: accessRule.id });
	const stored = async () =>
		(await db.select().from(accessRule).where(eq(accessRule.id, rule!.id)))[0];
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/rules/${rule!.id}`);
		await db.update(accessRule).set({ action: 'deny' }).where(eq(accessRule.id, rule!.id));

		await page.getByTestId('rule-priority').fill('5');
		await page.getByTestId('rule-save').click();
		await expect(page.getByTestId('stale-edit')).toBeVisible();
		await expect(page.getByTestId('rule-priority')).toHaveValue('5');
		expect(await stored()).toMatchObject({ action: 'deny', priority: 100 });

		await page.reload();
		await db.update(accessRule).set({ priority: 7 }).where(eq(accessRule.id, rule!.id));
		await page.getByTestId('rule-delete').click();
		await page.getByTestId('rule-delete-confirm').click();
		await expect(page.getByTestId('stale-edit')).toBeVisible();
		expect(await stored()).toMatchObject({ action: 'deny', priority: 7 });

		await page.reload();
		await page.getByTestId('rule-priority').fill('8');
		await page.getByTestId('rule-save').click();
		await expect(page.getByTestId('rule-saved')).toBeVisible();
		await page.getByTestId('rule-priority').fill('9');
		await page.getByTestId('rule-save').click();
		await expect.poll(async () => (await stored())?.priority).toBe(9);
	} finally {
		await db.delete(accessRule).where(eq(accessRule.id, rule!.id));
		await close();
	}
});

test('an API client that changed since the page loaded is not overwritten', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const staffId = await seedStaff(db);
	const { principalId } = await createApiClient(db, { staffId, scopes: ['content:read'] });
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/api-clients/${principalId}/edit`);
		await db
			.update(servicePrincipal)
			.set({ scopes: [], updatedAt: new Date(Date.now() + 60_000) })
			.where(eq(servicePrincipal.id, principalId));

		await page.getByTestId('api-client-name').fill('Renamed');
		await page.getByTestId('save-bar-save').click();
		await expect(page.getByTestId('stale-edit')).toBeVisible();
		await expect(page.getByTestId('api-client-name')).toHaveValue('Renamed');
		const [row] = await db
			.select({ scopes: servicePrincipal.scopes })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, principalId));
		expect(row?.scopes).toEqual([]);
	} finally {
		await deleteApiClients(db, [principalId]);
		await db.delete(staffUser).where(eq(staffUser.id, staffId));
		await close();
	}
});
