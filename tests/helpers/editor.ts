import { expect, type Page } from '@playwright/test';
import { submitAndWait } from './admin';

const SAVE = '?/save';

/** What the editor's form would post, without the version and the save bar's own fields. */
export function formValues(page: Page): Promise<Record<string, string[]>> {
	return page.getByTestId('editor-form').evaluate((form) => {
		const values: Record<string, string[]> = {};
		for (const [name, value] of new FormData(form as HTMLFormElement)) {
			if (name.startsWith('_') || name === 'expectedUpdatedAt' || typeof value !== 'string')
				continue;
			(values[name] ??= []).push(value);
		}
		return values;
	});
}

/** Saves, and expects every field to show afterwards what it showed before. */
export async function saveKeepingForm(page: Page) {
	const before = await formValues(page);
	await submitAndWait(page, 'save-bar-save', SAVE);
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	expect(await formValues(page)).toEqual(before);
}

/** Holds back the requests to `action`; the returned function lets it go and waits for its end. */
export async function holdPost(page: Page, action: string) {
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	const isAction = (url: URL) => url.href.includes(action);
	await page.route(isAction, async (route) => {
		await released;
		await route.continue();
	});
	return async () => {
		release();
		await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
		await page.unroute(isAction);
	};
}

/**
 * Presses Save and makes `edit` before the answer arrives. The edit must stay in the form, and the
 * save bar must name `changed` and nothing else.
 */
export async function editDuringSave(page: Page, edit: () => Promise<unknown>, changed: string) {
	const release = await holdPost(page, SAVE);
	await Promise.all([
		page.waitForRequest((request) => request.method() === 'POST' && request.url().includes(SAVE)),
		page.getByTestId('save-bar-save').click()
	]);
	await edit();
	const edited = await formValues(page);
	await release();

	expect(await formValues(page)).toEqual(edited);
	await expect(page.getByTestId('save-bar-changes')).toHaveText(
		new RegExp(`^\\d+ [^:]+: ${changed.replace(/[()]/g, '\\$&')}$`)
	);
}
