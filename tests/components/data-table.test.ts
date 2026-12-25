import { beforeAll, beforeEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import ListPage from './ListPage.svelte';
import { hold, openSite, posts, settled, visit } from './kit/site';

let rows: { id: string; name: string; size?: number; broken?: boolean }[];

const without = (form: FormData) => {
	rows = rows.filter((row) => row.id !== form.get('id'));
};

beforeAll(() =>
	openSite({
		'/list': { component: ListPage, load: () => ({ rows }), actions: { delete: without } },
		'/archive': { component: ListPage, load: () => ({ rows }), actions: { archive: without } }
	})
);

beforeEach(async () => {
	rows = [
		{ id: 'b', name: 'beta', size: 10 },
		{ id: 'c', name: 'Gamma' },
		{ id: 'a', name: 'Alpha', size: 9, broken: true }
	];
	await visit('/list');
});

const search = page.getByTestId('item-search');
const sortBy = (column: string) => page.getByTestId(`item-sort-${column}`);

const headers = () =>
	Object.fromEntries(
		[...document.querySelectorAll('thead th')].map((th) => [
			th.textContent.trim(),
			th.getAttribute('aria-sort')
		])
	);

const listed = () =>
	[...document.querySelectorAll('tbody tr[data-testid]')]
		.map((line) => line.getAttribute('data-testid')!.slice('item-'.length))
		.filter((id) => !id.includes('-'));
const lists = (...ids: string[]) => expect.poll(listed).toEqual(ids);

test('lists the rows as they came, and sorts by a column up, down and not at all', async () => {
	await lists('b', 'c', 'a');
	expect(headers()).toMatchObject({ Name: 'none', Size: 'none', Note: null });
	await sortBy('name').click();
	await lists('a', 'b', 'c');
	expect(headers()).toMatchObject({ Name: 'ascending', Size: 'none', Note: null });
	await sortBy('name').click();
	await lists('c', 'b', 'a');
	expect(headers()).toMatchObject({ Name: 'descending', Size: 'none', Note: null });
	await sortBy('name').click();
	await lists('b', 'c', 'a');
});

test('sorts numbers as numbers, with what has none last either way', async () => {
	const inOrder = { ascending: ['a', 'b', 'c'], descending: ['b', 'a', 'c'] };
	const seen = new Set<string>();
	for (let click = 0; click < 2; click++) {
		await sortBy('size').click();
		const direction = headers().Size as keyof typeof inOrder;
		await lists(...inOrder[direction]);
		seen.add(direction);
	}
	expect(seen.size).toBe(2);
});

test('is searched, says how many are left, and is cleared again', async () => {
	await expect.element(page.getByText('3 of 3')).toBeVisible();
	await search.fill(' GAM ');
	await lists('c');
	await expect.element(page.getByText('1 of 3')).toBeVisible();

	await search.fill('delta');
	await lists();
	await expect.element(sortBy('name')).toBeVisible();
	const nothing = page.getByTestId('item-no-matches');
	await expect.element(nothing).toMatchTextContent('Nothing matches delta');
	await nothing.getByRole('button').click();
	await expect.element(search).toHaveValue('');
	await lists('b', 'c', 'a');
});

test('comes back as it was searched and sorted', async () => {
	await search.fill('a');
	await sortBy('name').click();
	await search.fill('m');
	await lists('c');
	await search.fill('a');
	await page.getByRole('link', { name: 'Elsewhere' }).click();
	await expect.element(page.getByRole('heading', { name: 'Another page' })).toBeVisible();
	history.back();
	await expect.element(search).toHaveValue('a');
	await lists('a', 'b', 'c');
});

test('opens a row’s details, and shows a problem only where there is one', async () => {
	const details = page.getByText('More about beta');
	await expect.element(details).not.toBeVisible();
	await page.getByTestId('item-details-b').click();
	await expect.element(details).toBeVisible();
	await expect.element(page.getByText('More about Gamma')).not.toBeVisible();
	await expect.element(page.getByText('Alpha is broken')).toBeVisible();
	await expect.element(page.getByTestId('item-b-problem')).not.toBeInTheDocument();
});

test('asks before an action that needs it, then posts the row it belongs to', async () => {
	await page.getByTestId('item-actions-c').click();
	await expect.element(page.getByTestId('open-c')).toHaveAccessibleName('Open: Gamma');
	await page.getByTestId('delete-c').click();
	await expect.element(page.getByText('Delete Gamma for good?')).toBeVisible();
	expect(posts).toEqual([]);

	const release = hold('delete');
	await page.getByTestId('delete-c-confirm').click();
	await expect.poll(() => posts).toEqual([{ action: 'delete', fields: { id: ['c'] } }]);
	await expect.element(page.getByTestId('delete-c-confirm')).toHaveAttribute('aria-busy', 'true');
	release();
	await lists('b', 'a');
});

test('posts an action that needs no question at once', async () => {
	await visit('/archive');
	await page.getByTestId('item-actions-b').click();
	await page.getByTestId('archive-b').click();
	await expect.poll(() => posts).toEqual([{ action: 'archive', fields: { id: ['b'] } }]);
	await settled();
	await lists('c', 'a');
});

test('of nothing says so in place of the table', async () => {
	rows = [];
	await visit('/archive');
	await expect.element(page.getByText('There is nothing yet.')).toBeVisible();
	await expect.element(page.getByRole('table')).not.toBeInTheDocument();
	await expect.element(search).not.toBeInTheDocument();
});
