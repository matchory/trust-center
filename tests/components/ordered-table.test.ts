import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { ControlStatus } from '../../src/lib/content-types';
import ControlsPage from '../../src/routes/(admin)/admin/controls/+page.svelte';
import type { PageProps as ControlsProps } from '../../src/routes/(admin)/admin/controls/$types';
import PosturePage from '../../src/routes/(admin)/admin/posture/+page.svelte';
import type { PageProps as PostureProps } from '../../src/routes/(admin)/admin/posture/$types';
import { hold, openSite, posts, settled, visit, type Answer } from './kit/site';

const locales = { locale: 'en', locales: ['de', 'en'], defaultLocale: 'de' };
const REFUSED = { status: 409, data: { field: 'ids', message: 'precondition' } };

let order: Record<string, string[]>;
let shown: string[];
let hidden: string[];

const same = (sent: FormDataEntryValue[], current: string[]) =>
	sent.join('\n') === current.join('\n');

const controls = () =>
	({
		...locales,
		segment: 'all',
		groups: Object.entries(order).map(([group, ids]) => ({
			id: group,
			name: `Group ${group}`,
			controls: ids.map((id) => ({
				id,
				slug: id,
				titles: { de: `Maßnahme ${id}`, en: `Control ${id}` },
				status: 'implemented' as ControlStatus,
				published: true,
				shown: true
			}))
		}))
	}) satisfies Partial<ControlsProps['data']>;

const statements = () =>
	({
		...locales,
		segment: 'all',
		documentTitles: {},
		statements: [...shown, ...hidden].map((id) => ({
			id,
			slug: id,
			label: `Statement ${id}`,
			status: 'none',
			linkKind: 'none',
			linkDocumentId: null,
			linkSection: null,
			linkUrl: null,
			published: shown.includes(id),
			textLocales: ['de', 'en']
		}))
	}) satisfies Partial<PostureProps['data']>;

function reorderControls(form: FormData): Answer | void {
	const group = String(form.get('groupId'));
	if (!same(form.getAll('expectedOrder'), order[group]!)) return REFUSED;
	order[group] = form.getAll('id').map(String);
}

function reorderPosture(form: FormData): Answer | void {
	const expected = (section: string) => form.getAll(`expectedOrder.${section}`);
	if (!same(expected('shown'), shown) || !same(expected('hidden'), hidden)) {
		return { status: 409, data: { field: 'shown', message: 'precondition' } };
	}
	shown = form.getAll('shown').map(String);
	hidden = form.getAll('hidden').map(String);
}

beforeAll(() =>
	openSite({
		'/admin/controls': {
			component: ControlsPage,
			load: controls,
			actions: { reorder: reorderControls }
		},
		'/admin/posture': {
			component: PosturePage,
			load: statements,
			actions: { reorder: reorderPosture }
		}
	})
);

const rowsIn = (list: string, section: string) =>
	[...document.querySelectorAll(`[data-testid="${list}-section-${section}"] tr[data-testid]`)].map(
		(row) => row.getAttribute('data-testid')!.slice(list.length + 1)
	);
const handle = (list: string, id: string) => page.getByTestId(`${list}-handle-${id}`);
const row = (list: string, id: string) => page.getByTestId(`${list}-${id}`);
const announcement = (list: string) => page.getByTestId(`${list}-announcement`);

/** Opens the row's menu and presses `item` in it. */
async function choose(list: string, id: string, item: string) {
	await page.getByTestId(`${list}-menu-${id}`).click();
	await row(list, id).getByTestId(item).click();
}

async function press(list: string, id: string, key: 'ArrowUp' | 'ArrowDown') {
	(handle(list, id).element() as HTMLElement).focus();
	await userEvent.keyboard(`{Alt>}{${key}}{/Alt}`);
}

const posted = async (count: number) => {
	await expect.poll(() => posts.length).toBe(count);
	await settled();
};

describe('a list in sections of their own', () => {
	beforeEach(async () => {
		order = { a: ['a1', 'a2', 'a3'], b: ['b1', 'b2', 'b3'] };
		await visit('/admin/controls');
	});

	test('is reordered from a row’s menu, and posts the order it started from', async () => {
		await choose('control', 'a3', 'move-up');
		await posted(1);
		expect(posts[0]!.fields).toEqual({
			groupId: ['a'],
			expectedOrder: ['a1', 'a2', 'a3'],
			id: ['a1', 'a3', 'a2']
		});
		expect(rowsIn('control', 'a')).toEqual(['a1', 'a3', 'a2']);
		expect(rowsIn('control', 'b')).toEqual(['b1', 'b2', 'b3']);
		await expect
			.element(announcement('control'))
			.toHaveTextContent('Control a3 is now at position 2 of 3.');
	});

	test('is reordered by keyboard, and the row keeps the focus', async () => {
		await press('control', 'a1', 'ArrowDown');
		await posted(1);
		await expect.element(handle('control', 'a1')).toHaveFocus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await posted(2);
		expect(order.a).toEqual(['a2', 'a3', 'a1']);
		expect(posts[1]!.fields.expectedOrder).toEqual(['a2', 'a1', 'a3']);
		await expect.element(handle('control', 'a1')).toHaveFocus();
	});

	test('is reordered by dragging, onto a row below or above', async () => {
		await handle('control', 'a1').dropTo(row('control', 'a2'));
		await posted(1);
		expect(order.a).toEqual(['a2', 'a1', 'a3']);
		await handle('control', 'a3').dropTo(row('control', 'a2'));
		await posted(2);
		expect(order.a).toEqual(['a3', 'a2', 'a1']);
		expect(rowsIn('control', 'a')).toEqual(['a3', 'a2', 'a1']);
	});

	test('keeps a row in its section', async () => {
		await handle('control', 'a1').dropTo(row('control', 'b2'));
		await press('control', 'a3', 'ArrowDown');
		await press('control', 'b1', 'ArrowUp');
		await page.getByTestId('control-menu-a3').click();
		await expect.element(row('control', 'a3').getByTestId('move-down')).toBeDisabled();
		await userEvent.keyboard('{Escape}');
		await choose('control', 'a3', 'move-up');
		await posted(1);
		expect(order).toEqual({ a: ['a1', 'a3', 'a2'], b: ['b1', 'b2', 'b3'] });
	});

	test('shows a move at once, and takes it back where it is refused', async () => {
		order.a = ['a1', 'a2', 'a3', 'a4'];
		const release = hold('reorder');
		await press('control', 'a3', 'ArrowUp');
		await expect.poll(() => rowsIn('control', 'a')).toEqual(['a1', 'a3', 'a2']);
		release();
		await posted(1);
		await expect
			.element(page.getByTestId('reorder-refused'))
			.toHaveTextContent(
				'The list was changed in the meantime, so your change is not saved. You now see it as it stands and can reorder again.'
			);
		expect(rowsIn('control', 'a')).toEqual(['a1', 'a2', 'a3', 'a4']);
		await expect.element(announcement('control')).toHaveTextContent('');

		await press('control', 'a4', 'ArrowUp');
		await posted(2);
		expect(order.a).toEqual(['a1', 'a2', 'a4', 'a3']);
		await expect.element(page.getByTestId('reorder-refused')).not.toBeInTheDocument();
	});

	test('sends one move at a time', async () => {
		const release = hold('reorder');
		await press('control', 'a3', 'ArrowUp');
		await expect.poll(() => posts.length).toBe(1);
		await press('control', 'b3', 'ArrowUp');
		release();
		await posted(1);
		expect(rowsIn('control', 'a')).toEqual(['a1', 'a3', 'a2']);
		expect(rowsIn('control', 'b')).toEqual(['b1', 'b2', 'b3']);
		expect(order.b).toEqual(['b1', 'b2', 'b3']);
	});

	// Both in one task, so that the second meets the first one's submit and not a list held still.
	function moveBothUp(...ids: string[]) {
		for (const id of ids) {
			handle('control', id)
				.element()
				.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })
				);
		}
	}

	test('takes back a move that lost its turn to another, and says so', async () => {
		moveBothUp('a3', 'b3');
		await posted(1);
		await expect
			.element(announcement('control'))
			.toHaveTextContent('Control b3 was not moved. Please try again.');
		expect(rowsIn('control', 'a')).toEqual(['a1', 'a3', 'a2']);
		expect(rowsIn('control', 'b')).toEqual(['b1', 'b2', 'b3']);

		await press('control', 'b3', 'ArrowUp');
		await posted(2);
		expect(order.b).toEqual(['b1', 'b3', 'b2']);
	});

	test('still says that a move was taken back when the one before it is refused', async () => {
		order.a = ['a1', 'a2', 'a3', 'a4'];
		moveBothUp('a3', 'b3');
		await posted(1);
		await expect.element(page.getByTestId('reorder-refused')).toBeVisible();
		await expect
			.element(announcement('control'))
			.toHaveTextContent('Control b3 was not moved. Please try again.');
	});

	test('cannot be reordered while a search hides some of it', async () => {
		await page.getByTestId('controls-search').fill('control a');
		await expect.element(handle('control', 'a1')).toBeDisabled();
		await expect.element(page.getByText('Clear the filters to reorder.')).toBeVisible();
		expect(rowsIn('control', 'a')).toEqual(['a1', 'a2', 'a3']);
		await expect.element(row('control', 'b1')).not.toBeInTheDocument();
		await page.getByTestId('controls-search').fill('nothing like it');
		await expect
			.element(page.getByTestId('control-no-matches'))
			.toHaveTextContent('Nothing matches nothing like it');
	});
});

describe('a list whose sections are one', () => {
	async function openPosture(on: string[], off: string[]) {
		shown = on;
		hidden = off;
		await visit('/admin/posture');
	}

	test('moves a row past the end of its section into the next', async () => {
		await openPosture(['s1', 's2'], ['h1', 'h2']);
		await press('posture', 's2', 'ArrowDown');
		await posted(1);
		expect(posts[0]!.fields).toEqual({
			'expectedOrder.shown': ['s1', 's2'],
			'expectedOrder.hidden': ['h1', 'h2'],
			shown: ['s1'],
			hidden: ['s2', 'h1', 'h2']
		});
		await expect
			.element(announcement('posture'))
			.toHaveTextContent('Statement s2 is now in “Not shown” at position 1 of 3.');
		await expect.element(handle('posture', 's2')).toHaveFocus();
	});

	test('moves a row into a section from its menu, and by dragging', async () => {
		await openPosture(['s1', 's2'], ['h1', 'h2']);
		await choose('posture', 'h2', 'move-into-shown');
		await posted(1);
		expect({ shown, hidden }).toEqual({ shown: ['s1', 's2', 'h2'], hidden: ['h1'] });
		await handle('posture', 'h1').dropTo(row('posture', 's1'), {
			targetPosition: { x: 200, y: 4 }
		});
		await posted(2);
		expect({ shown, hidden }).toEqual({ shown: ['h1', 's1', 's2', 'h2'], hidden: [] });
	});

	test('takes a row into an empty section', async () => {
		await openPosture(['s1', 's2'], []);
		const empty = page.getByTestId('posture-section-hidden-empty');
		await expect.element(empty).toHaveTextContent('Every statement is on the portal.');
		await handle('posture', 's1').dropTo(empty);
		await posted(1);
		expect({ shown, hidden }).toEqual({ shown: ['s2'], hidden: ['s1'] });
	});

	test('takes no row into a full section, and says so', async () => {
		await openPosture(['s1', 's2', 's3', 's4', 's5', 's6'], ['h1', 'h2']);
		const full = 'All 6 places on the portal are taken. Take a statement out first.';

		await page.getByTestId('posture-menu-h1').click();
		await expect.element(row('posture', 'h1').getByTestId('move-into-shown')).toBeDisabled();
		await expect
			.element(row('posture', 'h1').getByTestId('move-into-shown-full'))
			.toHaveTextContent(full);
		await userEvent.keyboard('{Escape}');

		await handle('posture', 'h1').dropTo(row('posture', 's2'));
		await expect.element(page.getByTestId('posture-full')).toHaveTextContent(full);
		await expect.element(announcement('posture')).toHaveTextContent(full);
		expect(rowsIn('posture', 'shown')).toEqual(shown);

		await press('posture', 's6', 'ArrowUp');
		await posted(1);
		expect(shown).toEqual(['s1', 's2', 's3', 's4', 's6', 's5']);
		await expect.element(page.getByTestId('posture-full')).not.toBeInTheDocument();
	});
});
