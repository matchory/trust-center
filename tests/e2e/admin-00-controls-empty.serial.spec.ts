import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createControl,
	createControlGroup,
	setControlTranslation
} from '../../src/lib/server/content/controls';
import { createDb } from '../../src/lib/server/db';
import { control, controlGroup } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Serial and named to sort first: an empty controls list exists only on the
// freshly provisioned database, before any other file has seeded a control.

test('an empty controls list offers to create the first control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls');

	await expect(page.getByTestId('controls-empty')).toBeVisible();
	await page.getByTestId('controls-empty-create').click();
	await expect(page).toHaveURL(/\/de\/admin\/controls\/new$/);
});

// "No more documents" with an empty search is only reachable when every
// document is linked, and in a shared database that is only certain while
// there are none at all — which is here, before any other file has seeded one.
// The control it needs is this test's own, and goes in its `finally`.
test('the evidence picker says when there is nothing left to link', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	let groupId: string | null = null;
	try {
		groupId = await createControlGroup(db, { slug: 'empty-picker' });
		const id = await createControl(db, { slug: 'empty-picker', groupId });
		await setControlTranslation(db, id, 'de', { title: 'Leerer Picker', description: null });

		await signInAsAdmin(page);
		await gotoAdmin(page, `/de/admin/controls/${id}`);
		await page.getByTestId('evidence-add').click();
		await expect(page.getByTestId('evidence-none-left')).toHaveText('Keine weiteren Dokumente.');
	} finally {
		if (groupId) {
			await db.delete(control).where(eq(control.groupId, groupId));
			await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
		}
		await close();
	}
});
