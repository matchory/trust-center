/// <reference types="@vitest/browser-playwright" />
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { cdp, page } from 'vitest/browser';
import {
	askedToLeave,
	duringSave,
	editor,
	formValues,
	link,
	openEditor,
	openEditorSite,
	saveAll,
	saves,
	stored,
	unlink,
	unsaved,
	whilePosting
} from './control-editor';
import { hold, loads, posts, settled, visit } from './kit/site';

beforeAll(openEditorSite);
beforeEach(openEditor);

/** By way of the other control, or its address would be the open one's and nothing would load. */
async function openPublished() {
	stored.one!.published = stored.two!.published = true;
	await visit('/admin/controls/two');
	await visit('/admin/controls/one');
}

const saysLive = (live: boolean) =>
	expect
		.poll(() => editor.save.query()?.textContent)
		.toEqual(live ? expect.stringContaining('live') : expect.not.stringContaining('live'));

async function followLink(path: string, heading: string) {
	const other = document.createElement('a');
	other.href = `/en${path}`;
	other.textContent = 'The other control';
	document.querySelector('nav')!.append(other);
	await page.getByRole('link', { name: 'The other control' }).click();
	await expect.element(editor.heading).toHaveTextContent(heading);
	other.remove();
}

describe('the save button of a published control', () => {
	beforeEach(openPublished);

	test('says whether the control is live afterwards, by the state picked', async () => {
		await editor.description.fill('Changed.');
		await saysLive(true);
		await editor.status('not_applicable').click();
		await saysLive(false);
		await editor.status('planned').click();
		await saysLive(true);
	});

	test('says so by the titles typed', async () => {
		await editor.title.fill('');
		await saysLive(true);
		await page.getByTestId('locale-tab-de').click();
		await page.getByTestId('translation-title-de').fill(' ');
		await saysLive(false);
		await page.getByTestId('translation-title-de').fill('Zutritt');
		await saysLive(true);
	});

	test('forgets what was discarded or taken back by hand', async () => {
		await editor.status('not_applicable').click();
		await saysLive(false);
		await editor.discard.click();
		await expect.element(editor.bar).not.toBeInTheDocument();
		await editor.title.fill('Way in');
		await saysLive(true);

		await editor.status('not_applicable').click();
		await editor.status('implemented').click();
		await saysLive(true);
	});

	test('goes by what was saved, and by what was picked while the save ran', async () => {
		await editor.status('not_applicable').click();
		await saveAll();
		await editor.title.fill('Way in');
		await saysLive(false);
		await duringSave(() => editor.status('planned').click());
		await unsaved('State');
		await saysLive(true);
		await saveAll();
		await editor.title.fill('Entry');
		await saysLive(true);
	});

	test('goes on by what was picked after a refused save', async () => {
		await editor.status('not_applicable').click();
		await editor.title.fill('');
		await editor.save.click();
		await expect.element(page.getByTestId('translation-error-en')).toBeVisible();
		await settled();
		await saysLive(false);
	});

	test('goes by a state that somebody else saved', async () => {
		stored.one!.status = 'not_applicable';
		await whilePosting(editor.publish, 'setPublished', async () => {});
		stored.one!.published = true;
		await whilePosting(editor.publish, 'setPublished', async () => {});
		await expect.element(editor.status('not_applicable').getByRole('radio')).toBeChecked();
		await editor.title.fill('Way in');
		await saysLive(false);
	});

	test('forgets a pick when another control is opened', async () => {
		await editor.status('not_applicable').click();
		askedToLeave(true);
		await followLink('/admin/controls/two', 'Second');
		await editor.title.fill('Only this');
		await saysLive(true);
	});
});

describe('another control opened by a link', () => {
	test('does not take over that a save had no answer', async () => {
		await editor.title.fill('Way in');
		saves.answer = () => 'lost';
		await editor.save.click();
		await expect.element(page.getByTestId('save-bar-unanswered')).toBeVisible();
		await settled();
		askedToLeave(true);
		await followLink('/admin/controls/two', 'Second');
		await expect.element(editor.bar).not.toBeInTheDocument();
		await editor.title.fill('Only this');
		await unsaved('Title (English)');
		await expect.element(page.getByTestId('save-bar-unanswered')).not.toBeInTheDocument();
	});

	test('while a save runs keeps its own changes when the answer arrives', async () => {
		await editor.title.fill('Way in');
		await link('report');
		const asked = askedToLeave(true);
		await duringSave(async () => {
			await followLink('/admin/controls/two', 'Second');
			await editor.description.fill('Of the second.');
			await unlink('policy');
			asked.mockClear();
			asked.mockReturnValue(false);
			await page.getByRole('link', { name: 'Elsewhere' }).click();
			await expect
				.poll(() => asked.mock.calls)
				.toEqual([['You have unsaved changes. Leave the page anyway?']]);
		});
		await expect.element(editor.heading).toHaveTextContent('Second');
		await unsaved('Description (English)', 'Evidence');
		expect(formValues()).toMatchObject({ 'description.en': ['Of the second.'] });
		expect(stored.one!.evidence).toEqual(['policy', 'report']);
		await saveAll();
		expect(stored.two!.texts.en).toEqual({ title: 'Second', description: 'Of the second.' });
		expect(stored.two!.evidence).toEqual([]);
	});
});

describe('the linked documents', () => {
	test('saved here give way to what somebody else saves later', async () => {
		await link('report');
		await saveAll();
		stored.one!.evidence = ['audit'];
		await whilePosting(editor.publish, 'setPublished', async () => {});
		await expect.element(editor.chip('audit')).toBeVisible();
		expect(formValues().evidence).toEqual(['audit']);
		await expect.element(editor.bar).not.toBeInTheDocument();
	});

	test('changed again after a refused save are what the next one stores', async () => {
		await unlink('policy');
		await editor.title.fill('');
		await editor.save.click();
		await expect.element(page.getByTestId('translation-error-en')).toBeVisible();
		await settled();
		await link('audit');
		await editor.title.fill('Way in');
		await saveAll();
		expect(stored.one!.evidence).toEqual(['audit']);
	});
});

test('Discard waits for a running save', async () => {
	await editor.title.fill('Way in');
	await duringSave(async () => {
		await editor.discard.click({ force: true });
		await expect.element(editor.title).toHaveValue('Way in');
	});
	await expect.element(editor.title).toHaveValue('Way in');
	expect(stored.one!.texts.en!.title).toBe('Way in');
});

test('what is being composed with an input method when a save ends is not lost', async () => {
	await editor.title.fill('Way in');
	const release = hold('load');
	posts.length = 0;
	await editor.save.click();
	await expect.poll(() => loads.length).toBe(1);
	await editor.description.click();
	await editor.description.fill('');
	await cdp().send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 });
	release();
	await settled();
	await expect.element(editor.description).toHaveFocus();
	await expect.element(editor.description).toHaveValue('か');
	await unsaved('Description (English)');
	await saveAll();
	expect(stored.one!.texts.en).toEqual({ title: 'Way in', description: 'か' });
});
