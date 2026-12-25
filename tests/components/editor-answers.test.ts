import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';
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

/** One change of each kind: a text, a pick, a list and what a component keeps itself. */
async function changeEverything() {
	await editor.title.fill('Way in');
	await editor.status('planned').click();
	await editor.group.selectOptions('network');
	await unlink('policy');
	await link('report');
}
const EVERYTHING = ['Evidence', 'Control group', 'State', 'Title (English)'];

async function storesEverything() {
	saves.answer = null;
	await saveAll();
	expect(stored.one).toMatchObject({
		status: 'planned',
		groupId: 'network',
		evidence: ['report']
	});
	expect(stored.one!.texts.en!.title).toBe('Way in');
}

describe('a save without an answer', () => {
	for (const [failure, answer] of [
		['a lost connection', () => 'lost' as const],
		[
			'a server error',
			() => Response.json({ type: 'error', error: { message: 'Internal Error' } }, { status: 500 })
		],
		[
			'a proxy’s error page',
			() =>
				new Response('<h1>Bad Gateway</h1>', {
					status: 502,
					headers: { 'content-type': 'text/html' }
				})
		]
	] as const) {
		test(`${failure} loses nothing, and says so`, async () => {
			await changeEverything();
			const typed = formValues();
			saves.answer = answer;
			await editor.save.click();
			await expect.element(page.getByTestId('save-bar-unanswered')).toBeVisible();
			await settled();
			expect(formValues()).toEqual(typed);
			await unsaved(...EVERYTHING);

			await storesEverything();
			await expect.element(page.getByTestId('save-bar-unanswered')).not.toBeInTheDocument();
		});
	}

	test('keeps what was changed while it ran', async () => {
		await editor.title.fill('Two');
		saves.answer = () => 'lost';
		await duringSave(async () => {
			await editor.title.fill('Three');
			await link('report');
		});
		await expect.element(page.getByTestId('save-bar-unanswered')).toBeVisible();
		await unsaved('Evidence', 'Title (English)');
		saves.answer = null;
		await saveAll();
		expect(stored.one!.texts.en!.title).toBe('Three');
		expect(stored.one!.evidence).toEqual(['policy', 'report']);
	});

	test('is said also when the old value was typed back', async () => {
		await editor.title.fill('Way in');
		saves.answer = () => 'lost';
		await duringSave(() => editor.title.fill('Entry'));
		await expect.element(page.getByTestId('save-bar-unanswered')).toBeVisible();
		await expect.element(editor.changes).not.toBeInTheDocument();
	});
});

test('a save after the session has ended keeps everything and offers to sign in', async () => {
	await changeEverything();
	const typed = formValues();
	saves.answer = () => ({ redirect: '/auth/sso/login?returnTo=%2Fadmin' });
	await editor.save.click();
	await expect.element(page.getByTestId('save-bar-signed-out')).toBeVisible();
	await expect
		.element(page.getByTestId('save-bar-sign-in'))
		.toHaveAttribute('href', '/auth/sso/login?returnTo=%2Fen%2Fadmin%2Fcontrols%2Fone');
	expect(formValues()).toEqual(typed);
	await unsaved(...EVERYTHING);
	await storesEverything();
});

describe('a refused save', () => {
	test('keeps everything, and shows the reason beside the field', async () => {
		await changeEverything();
		await editor.title.fill('');
		const typed = formValues();
		await editor.save.click();
		await expect.element(page.getByTestId('translation-error-en')).toBeVisible();
		await settled();
		expect(formValues()).toEqual(typed);
		await unsaved(...EVERYTHING);

		await editor.title.fill('Way in');
		await storesEverything();
		await expect.element(page.getByTestId('translation-error-en')).not.toBeInTheDocument();
	});

	test('keeps what was changed while it ran', async () => {
		await editor.title.fill('');
		await duringSave(async () => {
			await editor.description.fill('Later.');
			await unlink('policy');
		});
		await expect.element(page.getByTestId('translation-error-en')).toBeVisible();
		await expect.element(editor.description).toHaveValue('Later.');
		await unsaved('Evidence', 'Description (English)', 'Title (English)');
	});

	test('of a record that has moved on says so, keeps everything, and writes nothing', async () => {
		stored.one!.version++;
		stored.one!.status = 'in_progress';
		await changeEverything();
		const typed = formValues();
		await editor.save.click();
		await expect
			.element(page.getByTestId('stale-edit'))
			.toHaveTextContent(
				'This was changed after you opened it, so your changes were not saved. Reload to see the current version.'
			);
		await settled();
		expect(formValues()).toEqual(typed);
		await unsaved(...EVERYTHING);
		expect(stored.one!.status).toBe('in_progress');
		await editor.save.click();
		await expect.poll(() => posts.length).toBe(2);
		await settled();
		expect(stored.one!.status).toBe('in_progress');
	});
});

describe('an action beside the form', () => {
	const publishing = (edit: () => Promise<unknown>) =>
		whilePosting(editor.publish, 'setPublished', edit);

	test('waits for unsaved changes, and is offered again without them', async () => {
		await expect.element(editor.publish).toBeEnabled();
		await editor.title.fill('Way in');
		await expect.element(editor.publish).toBeDisabled();
		await editor.discard.click();
		await expect.element(editor.publish).toBeEnabled();
	});

	test('reloads the page, and nothing counts as unsaved', async () => {
		await publishing(async () => {});
		await expect.element(page.getByTestId('editor-state')).toHaveTextContent('Published');
		await expect.element(editor.bar).not.toBeInTheDocument();
		expect(stored.one!.published).toBe(true);
	});

	test('leaves what was changed meanwhile, which can then be saved', async () => {
		await publishing(changeEverything);
		await expect.element(page.getByTestId('editor-state')).toHaveTextContent('Published');
		await unsaved(...EVERYTHING);
		await storesEverything();
		expect(stored.one!.published).toBe(true);
	});

	test('brings what somebody else saved, which is no change of one’s own', async () => {
		stored.one!.texts.en!.title = 'Theirs';
		stored.one!.status = 'planned';
		stored.one!.evidence = ['audit'];
		await publishing(async () => {});
		await expect.element(editor.title).toHaveValue('Theirs');
		await expect.element(editor.chip('audit')).toBeVisible();
		await expect.element(editor.chip('policy')).not.toBeInTheDocument();
		expect(formValues()).toMatchObject({ status: ['planned'], evidence: ['audit'] });
		await expect.element(editor.bar).not.toBeInTheDocument();
	});

	test('says when a field being changed was saved by somebody else, and keeps the change', async () => {
		const release = hold('load');
		await editor.publish.click();
		await expect.poll(() => loads.length).toBe(1);
		await editor.title.fill('Mine');
		stored.one!.texts.en!.title = 'Theirs';
		release();
		await settled();
		await expect.element(page.getByTestId('save-bar-overtaken')).toBeVisible();
		await expect.element(editor.title).toHaveValue('Mine');
		await unsaved('Title (English)');

		await editor.title.fill('Theirs');
		await expect.element(editor.bar).not.toBeInTheDocument();
		await editor.title.fill('Mine');
		await unsaved('Title (English)');
		await expect.element(page.getByTestId('save-bar-overtaken')).not.toBeInTheDocument();
		await saveAll();
		expect(stored.one!.texts.en!.title).toBe('Mine');
	});
});

describe('the editor of another item', () => {
	const openOther = async () => {
		const other = document.createElement('a');
		other.href = '/en/admin/controls/two';
		other.textContent = 'The other control';
		document.querySelector('nav')!.append(other);
		await page.getByRole('link', { name: 'The other control' }).click();
		await expect.element(editor.heading).toHaveTextContent('Second');
		other.remove();
	};

	test('opened by a link starts afresh', async () => {
		await changeEverything();
		askedToLeave(true);
		await openOther();
		await expect.element(editor.title).toHaveValue('Second');
		await expect.element(editor.bar).not.toBeInTheDocument();
		expect(formValues()).toMatchObject({
			status: ['implemented'],
			groupId: ['access'],
			evidence: ['policy']
		});
		await editor.title.fill('Only this');
		await unsaved('Title (English)');
		await saveAll();
		expect(stored.two!.texts.en!.title).toBe('Only this');
		expect(stored.one!.texts.en!.title).toBe('Entry');
	});
});

test('a text stored with Windows line breaks opens without a change', async () => {
	stored.two!.texts.en!.description = 'one\r\ntwo';
	await visit('/admin/controls/two');
	await expect.element(editor.description).toHaveValue('one\ntwo');
	await expect.element(editor.publish).toBeEnabled();
	await expect.element(editor.bar).not.toBeInTheDocument();
});
