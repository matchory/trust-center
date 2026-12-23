import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { createLabel, deleteLabel, getLabel } from '../../src/lib/server/access/labels';
import { createDb } from '../../src/lib/server/db';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';
import { BY } from '../setup/fixtures';

const { db, close } = createDb(process.env.DATABASE_URL!);
const made: string[] = [];

test.afterAll(async () => {
	for (const id of made) await deleteLabel(db, id, BY);
	await close();
});

async function label(name: string) {
	const key = name.toLowerCase().replaceAll(' ', '-');
	const id = await createLabel(db, { key, name, description: 'Aus dem CRM' }, BY);
	made.push(id);
	return { id, key };
}

test('a label is named, its key made from the name, and pickers show the name', async ({
	page
}) => {
	await signInAsAdmin(page);
	const suffix = randomUUID().slice(0, 8);
	const key = `bestandskunde-${suffix}`;

	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(`Bestandskunde ${suffix}`);
	await submitAndWait(page, 'label-create', '?/create');

	await expect(page.getByTestId('label-key-shown')).toHaveText(key);

	await gotoAdmin(page, '/de/admin/labels');
	const row = page.getByTestId(`label-row-${key}`);
	await expect(row).toContainText(`Bestandskunde ${suffix}`);
	await expect(row).toContainText(key);

	await row.getByRole('link', { name: `Bestandskunde ${suffix}` }).click();
	await expect(page.getByTestId('label-key-shown')).toHaveText(key);
	await page.getByTestId('label-name').fill(`Kunde seit Jahren ${suffix}`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toBeHidden();
	await expect(page.getByTestId('label-name')).toHaveValue(`Kunde seit Jahren ${suffix}`);

	await gotoAdmin(page, '/de/admin/rules/new');
	await expect(
		page
			.getByTestId('rule-required-label')
			.locator('option', { hasText: `Kunde seit Jahren ${suffix}` })
	).toHaveCount(1);

	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill('Doppelt');
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');
	await expect(page.getByTestId('error-key')).toContainText('schon ein anderes Merkmal');

	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId(`label-delete-${key}`).click();
	await expect(page.getByTestId(`label-row-${key}`)).toContainText(
		`„Kunde seit Jahren ${suffix}“ wird gelöscht, mit den 0 Angaben`
	);
	await expect(page.getByTestId(`label-row-${key}`)).toContainText(
		'wird sein ganzer Aufruf abgelehnt'
	);
	await submitAndWait(page, `label-delete-${key}-confirm`, '?/delete');
	await expect(page.getByTestId(`label-row-${key}`)).toHaveCount(0);
});

test('the label editor has a save bar, discards, asks before leaving, and refuses a stale save', async ({
	page
}) => {
	await signInAsAdmin(page);
	const suffix = randomUUID().slice(0, 8);
	const key = `editor-${suffix}`;

	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(`Editor ${suffix}`);
	await submitAndWait(page, 'label-create', '?/create');
	await expect(page.getByTestId('label-key-shown')).toHaveText(key);
	const url = page.url();

	await expect(page.getByTestId('save-bar')).toBeHidden();

	await page.getByTestId('label-description').fill('Entwurf');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(page.getByTestId('save-bar-changes')).toContainText('Beschreibung');
	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('save-bar')).toBeHidden();
	await expect(page.getByTestId('label-description')).toHaveValue('');

	await page.getByTestId('label-description').fill('Entwurf');
	let asked = 0;
	page.once('dialog', (dialog) => {
		asked++;
		void dialog.dismiss();
	});
	await page.getByRole('link', { name: 'Merkmale', exact: true }).first().click();
	await expect.poll(() => asked).toBe(1);
	await expect(page).toHaveURL(url);
	await expect(page.getByTestId('label-description')).toHaveValue('Entwurf');

	const other = await page.context().newPage();
	await gotoAdmin(other, url);
	await other.getByTestId('label-description').fill('Theirs');
	await submitAndWait(other, 'save-bar-save', '?/save');
	await other.close();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('stale-edit')).toBeVisible();
	await gotoAdmin(page, url);
	await expect(page.getByTestId('label-description')).toHaveValue('Theirs');

	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId(`label-delete-${key}`).click();
	await submitAndWait(page, `label-delete-${key}-confirm`, '?/delete');
	await expect(page.getByTestId(`label-row-${key}`)).toHaveCount(0);
});

test('a key that differs from the name is shown right after the label is created', async ({
	page
}) => {
	const suffix = randomUUID().slice(0, 8);
	const { key } = await label(`Kunde ${suffix}`);
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(`Kunde ${suffix}`);
	await submitAndWait(page, 'label-create', '?/create');

	await expect(page.getByTestId('label-key-shown')).toHaveText(`${key}-2`);
	made.push(page.url().split('/').pop()!);
});

test('saves one after the other keep every field of a label, and edits made meanwhile', async ({
	page
}) => {
	const suffix = randomUUID().slice(0, 8);
	const { id, key } = await label(`Eins ${suffix}`);
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId(`label-row-${key}`).getByRole('link').click();
	const name = page.getByTestId('label-name');
	const description = page.getByTestId('label-description');

	await name.fill(`Zwei ${suffix}`);
	await saveKeepingForm(page);
	await description.fill('Neu beschrieben');
	await saveKeepingForm(page);
	expect(await getLabel(db, id)).toMatchObject({
		key,
		name: `Zwei ${suffix}`,
		description: 'Neu beschrieben'
	});

	await name.fill(`Drei ${suffix}`);
	await editDuringSave(page, () => description.fill('Währenddessen'), 'Beschreibung');
	await editDuringSave(page, () => description.fill('Und noch einmal'), 'Beschreibung');
	await saveKeepingForm(page);
	expect(await getLabel(db, id)).toMatchObject({
		name: `Drei ${suffix}`,
		description: 'Und noch einmal'
	});
});

test.describe('with JavaScript disabled', () => {
	test.use({ javaScriptEnabled: false });

	test('a description that is too long is refused beside its field, and kept', async ({ page }) => {
		const { id } = await label(`Lang ${randomUUID().slice(0, 8)}`);
		const long = 'x'.repeat(501);
		await signInAsAdmin(page);

		await page.goto('/de/admin/labels?new');
		await page.getByTestId('label-name').fill('Zu lang');
		await page.getByTestId('label-description').evaluate((field) => {
			field.removeAttribute('maxlength');
		});
		await page.getByTestId('label-description').fill(long);
		await page.getByTestId('label-create').click();
		await expect(page.getByTestId('error-description')).toContainText('Höchstens 500 Zeichen.');
		await expect(page.getByTestId('label-description')).toHaveValue(long);

		await page.goto(`/de/admin/labels/${id}`);
		await page.getByTestId('label-description').evaluate((field) => {
			field.removeAttribute('maxlength');
		});
		await page.getByTestId('label-description').fill(long);
		await page.getByTestId('save-bar-save').click();
		await expect(page.getByTestId('error-description')).toContainText('Höchstens 500 Zeichen.');
	});
});
