import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createGroup,
	deleteGroup,
	getGroup,
	setDocumentGroups
} from '../../src/lib/server/access/groups';
import {
	createCategory,
	createDocument,
	deleteDocument,
	setDocumentTranslation
} from '../../src/lib/server/content/documents';
import { createDb } from '../../src/lib/server/db';
import { document as documentTable, documentCategory } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';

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

		// A save over a version somebody else moved meanwhile is refused.
		const url = page.url();
		await gotoAdmin(page, url);
		const other = await page.context().newPage();
		await gotoAdmin(other, url);
		await other.getByTestId('group-name-en').fill(`Theirs ${suffix}`);
		await submitAndWait(other, 'save-bar-save', '?/save');
		await other.close();
		await page.getByTestId('group-name-en').fill(`Mine ${suffix}`);
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('stale-edit')).toBeVisible();
		await gotoAdmin(page, url);
		await expect(page.getByTestId('group-name-en')).toHaveValue(`Theirs ${suffix}`);

		// An empty group: deleting it says what goes and what stays.
		await expect(page.getByTestId('group-delete-sentence')).toContainText(
			'Its 0 documents stay, just no longer in this group.'
		);
		await openConfirm(page, 'delete');
		await page.getByTestId('delete-confirm').click();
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
		const chips = page.locator('[data-testid^="members-chip-"]');
		await expect(chips).toContainText(`doc-${suffix}`);

		// The chip's title leads to the document; removing is a button of its own,
		// the next stop for the keyboard, with its own name.
		const link = chips.getByRole('link', { name: `doc-${suffix}`, exact: true });
		await expect(link).toHaveAttribute('href', /\/de\/admin\/documents\/[0-9a-f-]{36}$/);
		await link.focus();
		await page.keyboard.press('Tab');
		await expect(
			chips.getByRole('button', { name: `doc-${suffix} entfernen`, exact: true })
		).toBeFocused();

		// And from the group's side: removed here, in the one save.
		await page.locator('[data-remove]').first().click();
		await expect(page.getByTestId('save-bar-changes')).toContainText('Dokumente in dieser Gruppe');
		await submitAndWait(page, 'save-bar-save', '?/save');
		await gotoAdmin(page, '/de/admin/groups');
		await expect(page.getByTestId(`group-held-pentest-pack-${suffix}`)).toHaveText('0 Dokumente');

		// Added back from the group's side, through the picker's search.
		await page.getByTestId(`group-row-pentest-pack-${suffix}`).getByRole('link').click();
		await page.getByTestId('members-add').click();
		await page.locator('[data-testid^="members-option-"]', { hasText: `doc-${suffix}` }).click();
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(chips).toContainText(`doc-${suffix}`);
		await gotoAdmin(page, '/de/admin/groups');
		await expect(page.getByTestId(`group-held-pentest-pack-${suffix}`)).toHaveText('1 Dokument');
	});

	test('a picked document deleted before the save is named, and the rest is saved', async ({
		page
	}) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const suffix = randomUUID().slice(0, 8);
		const groupId = await createGroup(db, { slug: `gone-${suffix}` });
		const categoryId = await createCategory(db, { slug: `gone-${suffix}` });
		try {
			const [kept, gone] = [
				await createDocument(db, { slug: `bleibt-${suffix}`, categoryId }),
				await createDocument(db, { slug: `geht-${suffix}`, categoryId })
			];
			await setDocumentTranslation(db, gone, 'de', { title: `Bericht ${suffix}`, summary: null });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/groups/${groupId}`);
			for (const id of [kept, gone]) {
				await page.getByTestId('members-add').click();
				await page.getByTestId(`members-option-${id}`).click();
			}
			await deleteDocument(db, {
				id: gone,
				actor: { type: 'system', id: null },
				ip: undefined,
				name: `Bericht ${suffix}`
			});
			await submitAndWait(page, 'save-bar-save', '?/save');

			await expect(page.getByTestId('members-gone')).toHaveText(
				`„Bericht ${suffix}“ wurde gelöscht, bevor Sie gespeichert haben, und ist deshalb nicht in dieser Gruppe.`
			);
			await expect(page.getByTestId(`members-chip-${kept}`)).toBeVisible();
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
		} finally {
			await deleteGroup(db, groupId);
			await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});

	// A document's own editor changes a group's members without moving the
	// group's version, so nothing refuses the next save here. A save reloads
	// what the page compares with; the chips have to follow it, or the next
	// change to them would take the other document out unseen.
	test('a document added elsewhere is shown after a save and survives the next one', async ({
		page
	}) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const suffix = randomUUID().slice(0, 8);
		const groupId = await createGroup(db, { slug: `mit-${suffix}` });
		const categoryId = await createCategory(db, { slug: `mit-${suffix}` });
		try {
			const [first, elsewhere, picked] = [
				await createDocument(db, { slug: `erst-${suffix}`, categoryId }),
				await createDocument(db, { slug: `anderswo-${suffix}`, categoryId }),
				await createDocument(db, { slug: `gewaehlt-${suffix}`, categoryId })
			];
			await setDocumentGroups(db, first, [groupId]);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/groups/${groupId}`);
			await expect(page.getByTestId(`members-chip-${first}`)).toBeVisible();

			await setDocumentGroups(db, elsewhere, [groupId]);
			await page.getByTestId('group-name-de').fill(`Gruppe ${suffix}`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId(`members-chip-${elsewhere}`)).toBeVisible();

			await page.getByTestId('members-add').click();
			await page.getByTestId(`members-option-${picked}`).click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect([...(await getGroup(db, groupId))!.documentIds].sort()).toEqual(
				[first, elsewhere, picked].sort()
			);
		} finally {
			await deleteGroup(db, groupId);
			await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});
});

// Without JavaScript the refused create comes back at the action's own address,
// rendered anew: the form stays open and holds what was typed.
test.describe('with JavaScript disabled', () => {
	test.use({ javaScriptEnabled: false });

	test('a refused create keeps its form open with what was typed', async ({ page }) => {
		await signInAsAdmin(page);
		await page.goto('/de/admin/documents/categories?new');
		await page.getByTestId('category-name-en').fill('Only English');
		await page.getByTestId('category-create').click();

		await expect(page.getByTestId('error-category-name')).toBeVisible();
		await expect(page.getByTestId('category-name-en')).toHaveValue('Only English');

		await page.goto('/de/admin/groups?new');
		await page.getByTestId('group-name-en').fill('Only English');
		await page.getByTestId('group-description-en').fill('Kept');
		await page.getByTestId('group-create').click();
		await expect(page.getByTestId('error-group-name')).toBeVisible();
		await expect(page.getByTestId('group-description-en')).toHaveValue('Kept');
	});
});
