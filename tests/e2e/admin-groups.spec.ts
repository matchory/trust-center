import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createGroup,
	deleteGroup,
	getGroup,
	setDocumentGroups,
	setGroupTranslation
} from '../../src/lib/server/access/groups';
import {
	createCategory,
	createDocument,
	deleteDocument,
	setDocumentTranslation
} from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantGroup,
	document as documentTable,
	documentCategory,
	accessRequest,
	ndaTemplate,
	requester
} from '../../src/lib/server/db/schema';
import { createTemplate, setTemplateTranslation } from '../../src/lib/server/nda/templates';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';
import { awaitHydration } from '../helpers/hydration';
import { BY, seedGrant, seedRequest, seedRequester } from '../setup/fixtures';

test.describe('admin document groups', () => {
	test('a group is created by its name behind "New", renamed, and deleted', async ({ page }) => {
		await signInAsAdmin(page);
		const suffix = Date.now().toString(36);

		// English throughout: an unprefixed URL resolves to `de` here and would never show the `en`
		// name.
		await gotoAdmin(page, '/en/admin/groups');
		await expect(page.getByTestId('group-create-form')).toHaveCount(0);
		await page.getByTestId('group-new').click();
		await expect(page.getByTestId('group-create-form')).toBeVisible();

		await page.getByTestId('group-name-de').fill(`Kundenpaket ${suffix}`);
		await page.getByTestId('group-name-en').fill(`Customer pack ${suffix}`);
		await submitAndWait(page, 'group-create', '?/create');

		await expect(page.getByTestId('group-create-form')).toHaveCount(0);
		const row = page.getByTestId(`group-row-kundenpaket-${suffix}`);
		await expect(row).toContainText(`Customer pack ${suffix}`);

		await row.getByRole('link').click();
		await page.getByTestId('group-name-en').fill(`Customer bundle ${suffix}`);
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('group-name-en')).toHaveValue(`Customer bundle ${suffix}`);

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

		await expect(page.getByTestId('group-delete-sentence')).toContainText(
			'Its 0 documents stay, just no longer in this group.'
		);
		await openConfirm(page, 'delete');
		await page.getByTestId('delete-confirm').click();
		await expect(page).toHaveURL(/\/en\/admin\/groups$/);
		await expect(page.getByTestId(`group-row-kundenpaket-${suffix}`)).toHaveCount(0);
	});

	test('a name of symbols alone is refused for what it lacks', async ({ page }) => {
		await signInAsAdmin(page);
		for (const [path, testId] of [
			['/de/admin/groups', 'group'],
			['/de/admin/controls/groups', 'group'],
			['/de/admin/documents/categories', 'category']
		]) {
			await gotoAdmin(page, `${path}?new`);
			await page.getByTestId(`${testId}-name-de`).fill('§');
			await submitAndWait(page, `${testId}-create`, '?/create');
			await expect(page.getByTestId(`error-${testId}-name`)).toHaveText(
				'Verwenden Sie im Namen auf Deutsch mindestens einen lateinischen Buchstaben oder eine Ziffer.'
			);
			await expect(page.getByTestId(`${testId}-name-de`)).toHaveValue('§');
		}
	});

	test('groups and agreements that read the same show their slugs wherever one is chosen or judged', async ({
		page
	}) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const suffix = randomUUID().slice(0, 8);
		const name = `Zwilling ${suffix}`;
		const slugs = ['eins', 'zwei', 'allein'].map((slug) => `${slug}-${suffix}`);
		const names = [name, `${name.toUpperCase()}\u200b`, `Allein ${suffix}`];
		const shown = [`${names[0]} [${slugs[0]}]`, `${names[1]} [${slugs[1]}]`, names[2]!];
		const [groups, agreements] = [[] as string[], [] as string[]];
		for (const [index, slug] of slugs.entries()) {
			const group = await createGroup(db, { slug }, BY);
			await setGroupTranslation(db, group, 'de', { name: names[index]!, description: null });
			groups.push(group);
			const agreement = await createTemplate(db, { slug });
			await setTemplateTranslation(db, agreement, 'de', {
				name: names[index]!,
				description: null
			});
			agreements.push(agreement);
		}
		const categoryId = await createCategory(db, { slug: `zwilling-${suffix}` });
		const documentId = await createDocument(db, { slug: `zwilling-${suffix}`, categoryId });
		const requesterId = await seedRequester(db);
		const requestId = await seedRequest(db, { requesterId });
		const grantId = await seedGrant(db, { requesterId });
		for (const groupId of groups) await db.insert(accessGrantGroup).values({ grantId, groupId });
		try {
			await signInAsAdmin(page);
			for (const [path, prefix] of [
				['grants/new', 'invite-group'],
				[`requests/${requestId}`, 'decision-group'],
				[`documents/${documentId}`, 'document-group'],
				['groups', 'group-row']
			]) {
				await gotoAdmin(page, `/de/admin/${path}`);
				for (const [index, slug] of slugs.entries()) {
					const choice = page.getByTestId(`${prefix}-${slug}`);
					await expect(
						prefix === 'group-row' ? choice : page.locator('label', { has: choice })
					).toContainText(shown[index]!);
				}
				await expect(page.getByText(`[${slugs[2]}]`)).toHaveCount(0);
			}
			await gotoAdmin(page, `/de/admin/grants/${grantId}`);
			for (const text of shown) {
				await expect(page.getByTestId('scope-summary')).toContainText(text);
			}
			await expect(page.getByTestId('scope-summary')).not.toContainText(`[${slugs[2]}]`);
			for (const [path, select] of [
				[`groups/${groups[0]}`, 'group-agreement'],
				['settings/access', 'nda-default-template']
			]) {
				await gotoAdmin(page, `/de/admin/${path}`);
				for (const [index, id] of agreements.entries()) {
					await expect(page.getByTestId(select!).locator(`option[value="${id}"]`)).toHaveText(
						shown[index]!
					);
				}
			}
		} finally {
			await db.delete(accessGrant).where(eq(accessGrant.id, grantId));
			await db.delete(accessRequest).where(eq(accessRequest.id, requestId));
			await db.delete(requester).where(eq(requester.id, requesterId));
			for (const id of groups) await deleteGroup(db, id, BY);
			for (const id of agreements) await db.delete(ndaTemplate).where(eq(ndaTemplate.id, id));
			await db.delete(documentTable).where(eq(documentTable.id, documentId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});

	test('the editor says how many running grants its changes reach', async ({ page }) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const suffix = randomUUID().slice(0, 8);
		const groupId = await createGroup(db, { slug: `laufend-${suffix}` }, BY);
		const requesterId = await seedRequester(db);
		try {
			const live = await seedGrant(db, { requesterId });
			const revoked = await seedGrant(db, { requesterId });
			await db
				.update(accessGrant)
				.set({ revokedAt: new Date() })
				.where(eq(accessGrant.id, revoked));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/groups/${groupId}`);
			const sentence = page.getByTestId('group-running-grants');
			await expect(sentence).toHaveText('Derzeit umfasst keine laufende Freigabe diese Gruppe.');

			for (const grantId of [live, revoked]) {
				await db.insert(accessGrantGroup).values({ grantId, groupId });
			}
			await gotoAdmin(page, `/de/admin/groups/${groupId}`);
			await expect(sentence).toContainText('1 laufende Freigabe umfasst diese Gruppe.');
			await expect(page.getByTestId('group-delete-blocked')).toContainText('2 Freigaben');
		} finally {
			await db.delete(accessGrant).where(eq(accessGrant.requesterId, requesterId));
			await db.delete(requester).where(eq(requester.id, requesterId));
			await deleteGroup(db, groupId, BY);
			await close();
		}
	});

	async function openFull(page: Page, db: Db) {
		const suffix = randomUUID().slice(0, 8);
		const groupId = await createGroup(db, { slug: `voll-${suffix}` }, BY);
		for (const locale of ['de', 'en']) {
			await setGroupTranslation(db, groupId, locale, {
				name: `N ${locale} ${suffix}`,
				description: `D ${locale} ${suffix}`
			});
		}
		const categoryId = await createCategory(db, { slug: `voll-${suffix}` });
		const [first, second] = [
			await createDocument(db, { slug: `eins-${suffix}`, categoryId }),
			await createDocument(db, { slug: `zwei-${suffix}`, categoryId })
		];
		await setDocumentGroups(db, first, [groupId]);
		const agreementId = await createTemplate(db, { slug: `voll-${suffix}` });
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/groups');
		await page.getByTestId(`group-row-voll-${suffix}`).getByRole('link').click();
		await expect(page.getByTestId('group-name-de')).toHaveValue(`N de ${suffix}`);
		return {
			suffix,
			groupId,
			agreementId,
			first,
			second,
			async cleanUp() {
				await deleteGroup(db, groupId, BY);
				await db.delete(ndaTemplate).where(eq(ndaTemplate.id, agreementId));
				await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
				await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			}
		};
	}

	test('saves one after the other keep every field', async ({ page }) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const fx = await openFull(page, db);
		try {
			await page.getByTestId('group-name-de').fill(`Neu ${fx.suffix}`);
			await saveKeepingForm(page);
			await page.getByTestId('group-agreement').selectOption(fx.agreementId);
			await saveKeepingForm(page);
			await page.getByTestId('members-add').click();
			await page.getByTestId(`members-option-${fx.second}`).click();
			await saveKeepingForm(page);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('group-description-en').fill('New');
			await saveKeepingForm(page);

			const group = (await getGroup(db, fx.groupId))!;
			expect(group).toMatchObject({
				names: { de: `Neu ${fx.suffix}`, en: `N en ${fx.suffix}` },
				descriptions: { de: `D de ${fx.suffix}`, en: 'New' },
				ndaTemplateId: fx.agreementId
			});
			expect(group.documentIds.sort()).toEqual([fx.first, fx.second].sort());
		} finally {
			await fx.cleanUp();
			await close();
		}
	});

	test('a name in one language is removed from its tab once confirmed', async ({ page }) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const fx = await openFull(page, db);
		try {
			await page.getByTestId('locale-tab-en').click();
			await openConfirm(page, 'remove-translation-en');
			expect((await getGroup(db, fx.groupId))!.names).toHaveProperty('en');

			await submitAndWait(page, 'remove-translation-en-confirm', '?/removeTranslation');
			await expect(page.getByTestId('locale-tab-en')).toContainText('leer');
			await expect(page.getByTestId('group-name-en')).toHaveValue('');
			const group = (await getGroup(db, fx.groupId))!;
			expect(group.names).toEqual({ de: `N de ${fx.suffix}` });
			expect(group.descriptions).toEqual({ de: `D de ${fx.suffix}` });

			await page.getByTestId('group-name-en').fill(`Again ${fx.suffix}`);
			await saveKeepingForm(page);
			expect((await getGroup(db, fx.groupId))!.names.en).toBe(`Again ${fx.suffix}`);
		} finally {
			await fx.cleanUp();
			await close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const fx = await openFull(page, db);
		try {
			const name = page.getByTestId('group-name-de');
			const agreement = page.getByTestId('group-agreement');
			const add = async (id: string) => {
				await page.getByTestId('members-add').click();
				await page.getByTestId(`members-option-${id}`).click();
			};
			const remove = (id: string) =>
				page.getByTestId(`members-chip-${id}`).getByRole('button').click();

			await page.getByTestId('group-description-de').fill('Eins');
			await editDuringSave(page, () => name.fill('Zwei'), 'Name (Deutsch)');
			await editDuringSave(page, () => name.fill('Drei'), 'Name (Deutsch)');
			await editDuringSave(
				page,
				() => agreement.selectOption(fx.agreementId),
				'Vereinbarung für die Dokumente'
			);
			await editDuringSave(
				page,
				() => agreement.selectOption(''),
				'Vereinbarung für die Dokumente'
			);
			await editDuringSave(page, () => add(fx.second), 'Dokumente in dieser Gruppe');
			await editDuringSave(page, () => remove(fx.first), 'Dokumente in dieser Gruppe');
			await editDuringSave(page, () => add(fx.first), 'Dokumente in dieser Gruppe');
			await editDuringSave(page, () => remove(fx.second), 'Dokumente in dieser Gruppe');
			await saveKeepingForm(page);

			expect(await getGroup(db, fx.groupId)).toMatchObject({
				names: { de: 'Drei', en: `N en ${fx.suffix}` },
				descriptions: { de: 'Eins', en: `D en ${fx.suffix}` },
				ndaTemplateId: null,
				documentIds: [fx.first]
			});
		} finally {
			await fx.cleanUp();
			await close();
		}
	});

	test('documents put in or taken out elsewhere stay so after an edit made during a save', async ({
		page
	}) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const fx = await openFull(page, db);
		try {
			const [doc] = await db.select().from(documentTable).where(eq(documentTable.id, fx.first));
			const [theirs, mine] = [
				await createDocument(db, { slug: `drei-${fx.suffix}`, categoryId: doc!.categoryId }),
				await createDocument(db, { slug: `vier-${fx.suffix}`, categoryId: doc!.categoryId })
			];
			await page.reload();
			await awaitHydration(page);

			await setDocumentGroups(db, theirs, [fx.groupId]);
			await setDocumentGroups(db, fx.first, []);
			const add = async (id: string) => {
				await page.getByTestId('members-add').click();
				await page.getByTestId(`members-option-${id}`).click();
			};
			await add(fx.second);
			await editDuringSave(page, () => add(mine), 'Dokumente in dieser Gruppe');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);

			const stored = (await getGroup(db, fx.groupId))!.documentIds;
			expect(stored.sort()).toEqual([fx.second, theirs, mine].sort());
			await expect(page.getByTestId(`members-chip-${theirs}`)).toBeVisible();
			await expect(page.getByTestId(`members-chip-${fx.first}`)).toHaveCount(0);
		} finally {
			await fx.cleanUp();
			await close();
		}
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

		const link = chips.getByRole('link', { name: `doc-${suffix}`, exact: true });
		await expect(link).toHaveAttribute('href', /\/de\/admin\/documents\/[0-9a-f-]{36}$/);
		await link.focus();
		await page.keyboard.press('Tab');
		await expect(
			chips.getByRole('button', { name: `doc-${suffix} entfernen`, exact: true })
		).toBeFocused();

		await page.locator('[data-remove]').first().click();
		await expect(page.getByTestId('save-bar-changes')).toContainText('Dokumente in dieser Gruppe');
		await submitAndWait(page, 'save-bar-save', '?/save');
		await gotoAdmin(page, '/de/admin/groups');
		await expect(page.getByTestId(`group-held-pentest-pack-${suffix}`)).toHaveText('0 Dokumente');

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
		const groupId = await createGroup(db, { slug: `gone-${suffix}` }, BY);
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
			await deleteGroup(db, groupId, BY);
			await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});

	test('a document added elsewhere is shown after a save and survives the next one', async ({
		page
	}) => {
		const { db, close } = createDb(process.env.DATABASE_URL!);
		const suffix = randomUUID().slice(0, 8);
		const groupId = await createGroup(db, { slug: `mit-${suffix}` }, BY);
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
			await deleteGroup(db, groupId, BY);
			await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});
});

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
