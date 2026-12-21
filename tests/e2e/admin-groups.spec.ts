import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

test.describe('admin document groups', () => {
	test('a group is created by its name behind "New", renamed, and deleted', async ({ page }) => {
		await signInAsAdmin(page);
		const suffix = Date.now().toString(36);

		// English throughout: the list shows a translation only for the page's
		// resolved locale, and this project pins the browser to de-DE, so an
		// unprefixed navigation would resolve 'de' and never see the 'en' name
		// this test writes.
		await gotoAdmin(page, '/en/admin/groups');
		// The form is not on the page until "New" opens it.
		await expect(page.getByTestId('group-create-form')).toHaveCount(0);
		await page.getByTestId('group-new').click();
		await expect(page.getByTestId('group-create-form')).toBeVisible();

		await page.getByTestId('group-name-de').fill(`Kundenpaket ${suffix}`);
		await page.getByTestId('group-name-en').fill(`Customer pack ${suffix}`);
		await submitAndWait(page, 'group-create', '?/create');

		// The form closes, and the group is listed by its name; its slug is made
		// from the name in the default language.
		await expect(page.getByTestId('group-create-form')).toHaveCount(0);
		const row = page.getByTestId(`group-row-kundenpaket-${suffix}`);
		await expect(row).toContainText(`Customer pack ${suffix}`);

		await row.getByRole('link').click();
		await page.getByTestId('group-name-en').fill(`Customer bundle ${suffix}`);
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('group-name-en')).toHaveValue(`Customer bundle ${suffix}`);

		// An empty group: deleting it says what goes and what stays.
		await expect(page.getByTestId('group-delete-sentence')).toContainText(
			'Its 0 documents stay, just no longer in this group.'
		);
		page.once('dialog', (dialog) => dialog.accept());
		await page.getByTestId('delete').click();
		await expect(page).toHaveURL(/\/en\/admin\/groups$/);
		await expect(page.getByTestId(`group-row-kundenpaket-${suffix}`)).toHaveCount(0);
	});

	test('a group needs a name in the default language', async ({ page }) => {
		await signInAsAdmin(page);

		await gotoAdmin(page, '/de/admin/groups?new');
		await page.getByTestId('group-name-en').fill('Only English');
		await submitAndWait(page, 'group-create', '?/create');

		await expect(page.getByTestId('error-group-name')).toContainText('Deutsch');
	});

	test('assigns a document to a group, lists it, and shows the count', async ({ page }) => {
		await signInAsAdmin(page);
		const suffix = Date.now().toString(36);

		await gotoAdmin(page, '/de/admin/groups?new');
		await page.getByTestId('group-name-de').fill(`pentest-pack-${suffix}`);
		await submitAndWait(page, 'group-create', '?/create');
		await expect(page.getByTestId(`group-row-pentest-pack-${suffix}`)).toBeVisible();

		// No seeded document is guaranteed to exist across the shared e2e
		// database, so create one here rather than matching a fixture by name —
		// the same category+document setup admin-documents.spec.ts uses.
		await gotoAdmin(page, '/de/admin/documents/categories?new');
		await page.getByTestId('category-name-de').fill(`Zertifikate ${suffix}`);
		await submitAndWait(page, 'category-create', '?/create');

		await gotoAdmin(page, '/de/admin/documents/new');
		await page.getByTestId('document-title').fill(`doc-${suffix}`);
		await page.getByTestId('document-category').selectOption({ label: `Zertifikate ${suffix}` });
		await page.getByTestId('save-bar-save').click();
		await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

		await page.getByTestId(`document-group-pentest-pack-${suffix}`).check();
		await submitAndWait(page, 'save-bar-save', '?/save');

		await gotoAdmin(page, '/de/admin/groups');
		await expect(page.getByTestId(`group-held-pentest-pack-${suffix}`)).toHaveText('1 Dokument');

		await page.getByTestId(`group-row-pentest-pack-${suffix}`).getByRole('link').click();
		await expect(page.getByTestId('group-members')).toContainText(`doc-${suffix}`);
	});
});
