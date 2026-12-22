import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createControl, createControlGroup } from '../../src/lib/server/content/controls';
import { createCategory, createDocument } from '../../src/lib/server/content/documents';
import { createUpdate } from '../../src/lib/server/content/updates';
import { createDb } from '../../src/lib/server/db';
import {
	control,
	controlGroup,
	document,
	documentCategory,
	updatePost
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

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
	const documentId = await createDocument(db, { slug: `inflight-${suffix}`, categoryId });
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/documents/${documentId}`);
		await expect(page.getByTestId('document-status')).toHaveText('Draft');

		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route(
			(url) => url.search.startsWith('?/saveTranslations'),
			async (route) => {
				await held;
				await route.continue();
			}
		);

		await page.getByTestId('translation-title-de').fill(`Im Flug ${suffix}`);
		await page.getByTestId('translation-title-en').fill(`In flight ${suffix}`);
		const save = page.getByTestId('translation-save');
		await save.click();

		const publish = page.getByTestId('document-publish');
		await expect(publish).toHaveAttribute('aria-disabled', 'true');
		await expect(publish).toBeDisabled();
		await expect(publish).not.toHaveAttribute('disabled');
		await expect(save).toHaveAttribute('aria-busy', 'true');
		await expect(save).not.toHaveAttribute('aria-disabled');

		// Not awaited: Playwright holds a click on an `aria-disabled` button until the reload enables
		// it.
		const clicked = publish.click();
		release();
		await clicked;

		await expect(page.getByTestId('document-status')).toHaveText('Published');
		await expect(publish).toBeEnabled();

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
