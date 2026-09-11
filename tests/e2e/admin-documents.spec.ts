import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

// Unique per run so repeated local runs against the shared dev database do not
// collide on the slug unique constraint.
const suffix = Date.now().toString(36);

/**
 * Lifted out of the create-and-publish walk below: three cases in this file
 * only need a document to land on, and repeating the category-and-document
 * flow three times is how a fourth copy comes to disagree with the first
 * about what "a document" is. Leaves the browser on the new document's
 * editor.
 */
async function createDocument(page: Page, slug: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-slug').fill(`cat-${slug}`);
	await page.getByTestId('category-name-de').fill(`Kategorie ${slug}`);
	await page.getByTestId('category-name-en').fill(`Category ${slug}`);
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-cat-${slug}`)).toBeVisible();

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-slug').fill(slug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${slug}` });
	await page.getByTestId('document-create').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
}

test('an admin can create a category, a document, and publish it', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-slug').fill(`cat-${suffix}`);
	await page.getByTestId('category-name-de').fill('Zertifikate');
	await page.getByTestId('category-name-en').fill('Certificates');
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-cat-${suffix}`)).toContainText('Zertifikate');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-slug').fill(`doc-${suffix}`);
	await page.getByTestId('document-category').selectOption({ label: 'Zertifikate' });
	await page.getByTestId('document-create').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('ISO 27001 Zertifikat');
	await page.getByTestId('translation-save').click();
	await expect(page.getByTestId('translation-title-de')).toHaveValue('ISO 27001 Zertifikat');

	await page.getByTestId('document-publish').click();
	await expect(page.getByTestId('document-status')).toHaveText('published');

	// Published, public tier, and translated — so it is now on the portal.
	await page.goto('/de/documents');
	await expect(page.getByTestId(`document-doc-${suffix}`)).toBeVisible();
});

test('a document with no translation in any served locale stays off the portal', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-slug').fill(`untitled-${suffix}`);
	await page.getByTestId('document-category').selectOption({ index: 0 });
	await page.getByTestId('document-create').click();
	await page.getByTestId('document-publish').click();

	await page.goto('/de/documents');
	await expect(page.getByTestId(`document-untitled-${suffix}`)).toHaveCount(0);
});

test('rejects a slug that is not URL-safe', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-slug').fill('Not A Slug');
	await page.getByTestId('document-category').selectOption({ index: 0 });
	await page.getByTestId('document-create').click();

	await expect(page.getByTestId('error-slug')).toBeVisible();
});

test('the editor shows both locales at once, and who can see the document', async ({ page }) => {
	// §9.5's adopted interpretation: translating with the source visible is the
	// actual task, so the panes are stacked rather than one tab at a time. This
	// deployment runs LOCALES=de,en, so there are two.
	const slug = `stacked-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// Both title inputs visible, not just the active tab's.
	await expect(page.getByTestId('translation-title-de')).toBeVisible();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

	// The chips survive as status-and-anchor, keeping their frozen ids.
	await expect(page.getByTestId('locale-tab-de')).toBeVisible();

	// A6's rail.
	await expect(page.getByTestId('document-visibility')).toBeVisible();
	await expect(page.getByTestId('document-history')).toBeVisible();
});

test('taking a document down names what it would cost, and refuses until confirmed', async ({
	page
}) => {
	// §9.5's danger block. The count is the point: a confirm checkbox that says
	// nothing is a checkbox people tick without reading.
	const slug = `takedown-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	const block = page.getByTestId('document-takedown');
	await expect(block).toContainText('0');

	// Unchecked, the button is unavailable — asserted as the *refusal*, which is
	// an attribute that arrives, not a success element that is absent.
	await expect(page.getByTestId('document-delete')).toBeDisabled();

	await page.getByTestId('document-takedown-confirm').check();
	await expect(page.getByTestId('document-delete')).toBeEnabled();
});

test('the editor shows one filled button', async ({ page }) => {
	// A10, on the screen it most visibly failed on: this page had four
	// (publish, save meta, save translations, upload). §11's walk reads the nav
	// and so never saw a detail route.
	const slug = `oneprimary-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
});

test('a public-tier document names itself public rather than showing an empty scope', async ({
	page
}) => {
	// A `public` document is gated by no grant at all, so `ScopeSummary` (built
	// for scopes the `request`/`nda` tiers actually restrict) has nothing to
	// list and falls back to "Nothing" — which reads as an assurance of
	// restriction that isn't true. The panel must say "public", not "empty".
	const slug = `public-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// A `<select>` with no explicit `selected` defaults to its first option,
	// and that option happens to be `public` (`DOCUMENT_TIERS[0]`) — so
	// selecting `public` straight after creation would be a no-op that a
	// reordering of that array would silently stop testing. Set a different
	// tier first, so the switch below is an actual transition.
	await page.getByLabel('Zugriffsstufe').selectOption('request');
	await submitAndWait(page, 'document-save', '?/saveMeta');
	// `use:enhance` invalidates and re-renders after the response `submitAndWait`
	// already waited for, and that re-render lands asynchronously — selecting
	// again before it settles would have the incoming render clobber it. Waiting
	// for the select to reflect the save gives it a settled state to start from.
	await expect(page.getByLabel('Zugriffsstufe')).toHaveValue('request');

	await page.getByLabel('Zugriffsstufe').selectOption('public');
	await submitAndWait(page, 'document-save', '?/saveMeta');

	// Asserts the arrival of the public wording, never the absence of the
	// "Nothing" fallback — an absence assertion would pass before the save
	// response lands.
	await expect(page.getByTestId('document-visibility')).toContainText('Öffentlich');
});

test('the visibility panel warns that an unpublished document reaches nobody, tier or scope aside', async ({
	page
}) => {
	// Reachability needs both tier and status: the delivery route and the
	// portal listing both gate on `status = 'published'`, so an unpublished
	// document's scope below the caveat is not wrong, only not yet in effect.
	// A freshly created document is `draft`, which is why this is the ordinary
	// case, not an edge one.
	const slug = `draft-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.getByTestId('document-visibility')).toContainText('Nicht im Portal');

	await submitAndWait(page, 'document-publish', '?/setStatus');

	// Asserts the arrival of the normal scope text, not merely the caveat's
	// absence — an absence assertion is satisfied the instant it is evaluated,
	// before the publish response could possibly have landed.
	await expect(page.getByTestId('document-visibility')).toContainText('Öffentlich');
});
