import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createControl, createControlGroup } from '../../src/lib/server/content/controls';
import { createDb } from '../../src/lib/server/db';
import { control, controlGroup } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Operations spec §Operations, concurrency: a page saved over a version that
// changed since it loaded (a colleague's edit, or the person's own agent's) is
// refused with a sentence, not silently written over.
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

		// Somebody else saves first.
		await db
			.update(control)
			.set({ position: 7, updatedAt: new Date(Date.now() + 60_000) })
			.where(eq(control.id, controlId));

		await page.locator('input[name="position"]').fill('3');
		await page.getByTestId('control-save-meta').click();

		await expect(page.getByTestId('stale-edit')).toHaveText(
			'Someone changed this since you opened it. Reload to see their version.'
		);
		const [row] = await db
			.select({ position: control.position })
			.from(control)
			.where(eq(control.id, controlId));
		expect(row?.position).toBe(7);
	} finally {
		await db.delete(control).where(eq(control.id, controlId));
		await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
		await close();
	}
});
