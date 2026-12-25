import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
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
	unsaved
} from './control-editor';
import { hold, loads, posts, settled } from './kit/site';

beforeAll(openEditorSite);
beforeEach(openEditor);

describe('a save', () => {
	test('posts what was changed, is announced, and leaves nothing unsaved', async () => {
		await expect.element(editor.bar).not.toBeInTheDocument();
		await editor.title.fill('Way in');
		await editor.status('planned').click();
		await editor.group.selectOptions('network');
		await link('report');
		await unsaved('Evidence', 'Control group', 'State', 'Title (English)');

		await saveAll();
		expect(posts).toHaveLength(1);
		expect(posts[0]!.fields).toMatchObject({
			_changed: ['evidence', 'groupId', 'status', 'title.en'],
			'title.en': ['Way in'],
			status: ['planned'],
			groupId: ['network'],
			evidence: ['policy', 'report']
		});
		expect(stored.one).toMatchObject({
			groupId: 'network',
			status: 'planned',
			evidence: ['policy', 'report']
		});
		await expect.element(editor.announcement).toHaveTextContent('Saved.');
		await expect.element(editor.heading).toHaveFocus();
	});

	test('can follow another, each with what was changed since', async () => {
		await editor.title.fill('Way in');
		await saveAll();
		await unlink('policy');
		await saveAll();
		expect(posts[0]!.fields._changed).toEqual(['evidence']);
		await link('policy');
		await link('audit');
		await saveAll();
		await editor.title.fill('Entry');
		await saveAll();
		expect(stored.one!.texts.en!.title).toBe('Entry');
		expect(stored.one!.evidence).toEqual(['policy', 'audit']);
	});

	test('of a text the server trims shows it trimmed, and nothing is unsaved', async () => {
		await editor.title.fill('  Way in  ');
		await editor.description.fill('one\n\ntwo');
		await editor.save.click();
		await expect.element(editor.title).toHaveValue('Way in');
		await expect.element(editor.bar).not.toBeInTheDocument();
		expect(stored.one!.texts.en).toEqual({ title: 'Way in', description: 'one\n\ntwo' });
	});

	test('is sent once, however often it is pressed', async () => {
		await editor.title.fill('Way in');
		await duringSave(async () => {
			await userEvent.keyboard('{Enter}');
			await editor.title.click();
			await userEvent.keyboard('{Enter}');
		});
		expect(posts).toHaveLength(1);
	});

	test('is not sent by Enter in the search for a document', async () => {
		await editor.title.fill('Way in');
		await page.getByTestId('evidence-add').click();
		await page.getByRole('searchbox').fill('rep');
		await userEvent.keyboard('{Enter}');
		await saveAll();
		expect(posts).toHaveLength(1);
	});
});

describe('the save bar', () => {
	test('goes when every change is taken back by hand', async () => {
		await editor.title.fill('Way in');
		await editor.status('planned').click();
		await unlink('policy');
		await link('policy');
		await unsaved('State', 'Title (English)');
		await editor.title.fill('Entry');
		await editor.status('implemented').click();
		await expect.element(editor.bar).not.toBeInTheDocument();
	});

	test('discards every change, whatever kind of field it is in', async () => {
		const before = formValues();
		await editor.title.fill('Way in');
		await editor.status('planned').click();
		await editor.group.selectOptions('network');
		await unlink('policy');
		await link('report');
		await editor.discard.click();
		await expect.element(editor.bar).not.toBeInTheDocument();
		await expect.element(editor.chip('policy')).toBeVisible();
		expect(formValues()).toEqual(before);
		await expect.element(editor.heading).toHaveFocus();
		await expect.element(editor.announcement).toHaveTextContent('Changes discarded.');
	});

	test('discards to what was saved last, not to what the page was opened with', async () => {
		await editor.title.fill('Way in');
		await link('report');
		await saveAll();
		const saved = formValues();
		await editor.title.fill('Something else');
		await unlink('report');
		await editor.discard.click();
		await expect.element(editor.title).toHaveValue('Way in');
		await expect.element(editor.bar).not.toBeInTheDocument();
		expect(formValues()).toEqual(saved);
	});
});

describe('what is changed while a save runs', () => {
	test('stays in a text, and is what the next save stores', async () => {
		await editor.title.fill('Two');
		await duringSave(() => editor.title.fill('Three'));
		await unsaved('Title (English)');
		await expect.element(editor.title).toHaveValue('Three');
		await expect.element(editor.title).toHaveFocus();
		expect(stored.one!.texts.en!.title).toBe('Two');

		await duringSave(() => editor.title.fill('Four'));
		await unsaved('Title (English)');
		await saveAll();
		expect(stored.one!.texts.en!.title).toBe('Four');
	});

	test('stays while the page reloads after the save', async () => {
		await editor.title.fill('Two');
		const release = hold('load');
		await editor.save.click();
		await expect.poll(() => loads.length).toBe(1);
		await editor.title.fill('Three');
		await unlink('policy');
		release();
		await settled();
		await unsaved('Evidence', 'Title (English)');
		await expect.element(editor.title).toHaveValue('Three');
		await saveAll();
		expect(stored.one!.texts.en!.title).toBe('Three');
		expect(stored.one!.evidence).toEqual([]);
	});

	test('stays in a field the save did not carry', async () => {
		await editor.title.fill('Two');
		await duringSave(async () => {
			await editor.status('planned').click();
			await editor.group.selectOptions('network');
			await editor.description.fill('Later.');
		});
		await unsaved('Description (English)', 'Control group', 'State');
		await expect.element(editor.status('planned').getByRole('radio')).toBeChecked();
		await saveAll();
		expect(stored.one).toMatchObject({ status: 'planned', groupId: 'network' });
		expect(stored.one!.texts.en).toEqual({ title: 'Two', description: 'Later.' });
	});

	test('counts where it takes back what the save carried', async () => {
		await editor.status('planned').click();
		await duringSave(() => editor.status('implemented').click());
		await unsaved('State');
		await saveAll();
		expect(stored.one!.status).toBe('implemented');
	});

	test('stays among the linked documents', async () => {
		await editor.title.fill('Two');
		await duringSave(() => link('report'));
		await unsaved('Evidence');
		expect(formValues().evidence).toEqual(['policy', 'report']);

		await duringSave(() => unlink('policy'));
		await unsaved('Evidence');
		expect(formValues().evidence).toEqual(['report']);
		expect(stored.one!.evidence).toEqual(['policy', 'report']);

		await duringSave(async () => {
			await link('policy');
			await unlink('report');
		});
		await unsaved('Evidence');
		await saveAll();
		expect(stored.one!.evidence).toEqual(['policy']);
	});
});

describe('leaving', () => {
	const elsewhere = page.getByRole('link', { name: 'Elsewhere' });
	const arrivedElsewhere = () =>
		expect.element(page.getByRole('heading', { name: 'Another page' })).toBeVisible();

	test('asks while something is unsaved, and not once it is saved', async () => {
		await editor.title.fill('Way in');
		const asked = askedToLeave(false);
		await elsewhere.click();
		await expect
			.poll(() => asked.mock.calls)
			.toEqual([['You have unsaved changes. Leave the page anyway?']]);
		await expect.element(editor.title).toHaveValue('Way in');
		await saveAll();
		await elsewhere.click();
		await arrivedElsewhere();
		expect(asked).toHaveBeenCalledOnce();
	});

	test('asks while a save runs, and whoever leaves is not taken back', async () => {
		await editor.title.fill('Way in');
		const asked = askedToLeave(false);
		await duringSave(async () => {
			await elsewhere.click();
			await expect.poll(() => asked.mock.lastCall?.[0]).toContain('still being saved');
			await expect.element(editor.title).toBeVisible();
			asked.mockReturnValue(true);
			await elsewhere.click();
			await arrivedElsewhere();
		});
		await arrivedElsewhere();
		expect(stored.one!.texts.en!.title).toBe('Way in');
	});

	test('is not taken back by a refused save either', async () => {
		await editor.title.fill('Way in');
		saves.answer = () => ({ status: 409, data: { message: 'stale' } });
		askedToLeave(true);
		await duringSave(async () => {
			await elsewhere.click();
			await arrivedElsewhere();
		});
		await arrivedElsewhere();
	});
});
