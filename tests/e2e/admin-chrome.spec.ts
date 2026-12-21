import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createControl,
	createControlGroup,
	setControlGroupTranslation,
	setControlTranslation,
	updateControl
} from '../../src/lib/server/content/controls';
import { createDb } from '../../src/lib/server/db';
import { control, controlGroup } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * One group holding one control, removed in the test's own `finally` with the
 * connection it was made on — the pattern `admin-controls.spec.ts` explains.
 */
async function withControl(
	options: { published: boolean; status: 'planned' | 'not_applicable' },
	run: (seeded: { id: string; groupId: string; title: string }) => Promise<void>
) {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const suffix = randomUUID().slice(0, 8);
	let groupId: string | null = null;
	try {
		groupId = await createControlGroup(db, { slug: `chrome-${suffix}` });
		await setControlGroupTranslation(db, groupId, 'de', {
			name: `Kopf ${suffix}`,
			description: null
		});
		const id = await createControl(db, {
			slug: `chrome-${suffix}`,
			groupId,
			status: options.status
		});
		const title = `Kopfzeile ${suffix}`;
		await setControlTranslation(db, id, 'de', { title, description: null });
		if (options.published) await updateControl(db, id, { published: true });
		await run({ id, groupId, title });
	} finally {
		if (groupId) {
			await db.delete(control).where(eq(control.groupId, groupId));
			await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
		}
		await close();
	}
}

test('the breadcrumb links every crumb but the current page', async ({ page }) => {
	await withControl({ published: false, status: 'planned' }, async ({ id, title }) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/de/admin/controls/${id}`);

		const crumb = page.getByTestId('admin-breadcrumb');
		const record = page.getByTestId('admin-breadcrumb-record');
		await expect(record).toHaveText(title);
		await expect(record).toHaveAttribute('aria-current', 'page');
		await expect(record.getByRole('link')).toHaveCount(0);

		await crumb.getByRole('link', { name: 'Maßnahmen' }).click();
		await expect(page).toHaveURL(/\/de\/admin\/controls$/);

		// On the list itself the section is the current page, and so not a link.
		const section = page.getByTestId('admin-breadcrumb-section');
		await expect(section).toHaveAttribute('aria-current', 'page');
		await expect(section.getByRole('link')).toHaveCount(0);
	});
});

test('a nested page names itself, and its parent is the linked crumb before it', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants/new');

	// The heading is the page's own name: never "Freigaben · Einladen".
	const heading = page.getByRole('heading', { level: 1 });
	await expect(heading).toHaveText('Einladen');
	await expect(heading).not.toContainText('\u00b7');

	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Einladen');
	const parent = page.getByTestId('admin-breadcrumb-section').getByRole('link');
	await expect(parent).toHaveText('Freigaben');
	await expect(page).toHaveTitle(/^Einladen – Freigaben – /);

	await parent.click();
	await expect(page).toHaveURL(/\/de\/admin\/grants$/);
});

test('the theme button cycles light, dark, system', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	const html = page.locator('html');
	const button = page.getByTestId('theme-toggle');

	// "System" is the default and writes no attribute at all.
	await expect(html).not.toHaveAttribute('data-theme');
	await expect(button).toHaveAccessibleName('Appearance: System. Switch to Light.');

	await button.click();
	await expect(html).toHaveAttribute('data-theme', 'light');
	await expect(button).toHaveAccessibleName('Appearance: Light. Switch to Dark.');

	await button.click();
	await expect(html).toHaveAttribute('data-theme', 'dark');

	await button.click();
	await expect(html).not.toHaveAttribute('data-theme');
	await expect(page).toHaveURL(/\/en\/admin\/grants$/);
});

test.describe('on a small screen', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('the menu opens a drawer that navigates and then closes', async ({ page }) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin');

		const menu = page.getByTestId('admin-menu');
		const drawer = page.getByTestId('admin-drawer');
		// The sidebar's own nav is folded away below `lg`; the drawer is the way in.
		await expect(page.locator('nav.admin-nav')).toBeHidden();
		await expect(drawer).toBeHidden();

		await menu.click();
		await expect(drawer).toBeVisible();
		await drawer.getByRole('link', { name: 'Maßnahmen', exact: true }).click();
		await expect(page).toHaveURL(/\/de\/admin\/controls$/);
		await expect(drawer).toBeHidden();
		// The new page starts at its top, as after any navigation, rather than
		// back at the menu the drawer was opened from.
		await expect(menu).not.toBeFocused();

		await menu.click();
		await expect(drawer).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(drawer).toBeHidden();
		await expect(menu).toBeFocused();
	});
});

test.describe('on a small screen without JavaScript', () => {
	test.use({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });

	// The dialog cannot open without script, so the menu is a link to the
	// sidebar's own nav, which unfolds as the fragment's target.
	test('the menu still reaches the navigation', async ({ page }) => {
		await signInAsAdmin(page);
		await page.goto('/de/admin');

		const nav = page.locator('nav.admin-nav');
		await expect(nav).toBeHidden();
		await page.getByTestId('admin-menu').click();
		await expect(nav).toBeVisible();
		await nav.getByRole('link', { name: 'Maßnahmen', exact: true }).click();
		await expect(page).toHaveURL(/\/de\/admin\/controls$/);
	});
});

test('a published control the portal does not show says so, in its editor and the list', async ({
	page
}) => {
	await withControl({ published: true, status: 'not_applicable' }, async ({ id }) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/de/admin/controls/${id}`);
		await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht gezeigt');

		await gotoAdmin(page, '/de/admin/controls');
		await expect(page.getByTestId(`control-${id}`)).toContainText('Veröffentlicht, nicht gezeigt');
	});
});
