import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import InviteForm from './InviteForm.svelte';

const field = page.getByTestId('invite');
const problem = page.getByTestId('invite-problem');
const send = page.getByRole('button', { name: 'Send' });
const chipButton = (address: string) => page.getByRole('button', { name: address, exact: true });
const removeButton = (address: string) => page.getByRole('button', { name: `Remove ${address}` });

const onsend = vi.fn();

const chips = () =>
	[...document.querySelectorAll('[data-testid="invite-chip"]')].map((chip) =>
		chip.getAttribute('data-address')
	);
const chosen = (...addresses: string[]) => expect.poll(chips).toEqual(addresses);

beforeEach(() => void onsend.mockReset());

async function paste(text: string) {
	const clipboard = document.createElement('textarea');
	clipboard.value = text;
	document.body.append(clipboard);
	clipboard.select();
	await userEvent.copy();
	clipboard.remove();
	(field.element() as HTMLElement).focus();
	await userEvent.paste();
}

describe('an address typed', () => {
	for (const [end, keys] of [
		['Enter', '{Enter}'],
		['Tab', '{Tab}'],
		['a comma', ','],
		['a space', ' ']
	] as const) {
		test(`becomes a chip with ${end}, and is what the form posts`, async () => {
			await render(InviteForm, { onsend });
			await userEvent.type(field, `Ada@Acme.example${keys}`);
			await chosen('ada@acme.example');
			expect(onsend).not.toHaveBeenCalled();
			await send.click();
			expect(onsend).toHaveBeenCalledExactlyOnceWith({
				emails: ['ada@acme.example'],
				names: [''],
				left: [expect.stringMatching(/^\s*$/)]
			});
		});
	}

	test('is a chip before the button pressed next acts, and its press counts', async () => {
		await render(InviteForm, { onsend });
		await userEvent.type(field, 'ada@acme.example');
		await page.getByRole('checkbox').click();
		await chosen('ada@acme.example');
		await expect.element(page.getByRole('checkbox')).toBeChecked();

		await userEvent.type(field, 'bob@acme.example');
		await send.click();
		expect(onsend.mock.lastCall![0].emails).toEqual(['ada@acme.example', 'bob@acme.example']);
	});

	test('stays in the field when it is not valid, with the reason, and nothing is sent', async () => {
		await render(InviteForm, { onsend });
		await userEvent.type(field, 'ada@acme.example, not-an-address{Enter}');
		await expect.element(field).toHaveValue('not-an-address');
		await expect.element(problem).toHaveTextContent('not-an-address is not a valid email address.');
		await expect.element(field).toHaveAccessibleDescription(/not a valid email address/);
		await send.click();
		await expect.element(field).toHaveFocus();
		expect(onsend).not.toHaveBeenCalled();

		await field.fill('bob@acme.example');
		await expect.element(problem).not.toBeInTheDocument();
		await send.click();
		expect(onsend.mock.lastCall![0].emails).toEqual(['ada@acme.example', 'bob@acme.example']);
	});

	test('twice is listed once', async () => {
		await render(InviteForm, { onsend });
		await userEvent.type(field, 'ada@acme.example{Enter}ADA@acme.example{Enter}');
		await expect.element(problem).toHaveTextContent('ada@acme.example is already in the list.');
		await chosen('ada@acme.example');
	});

	test('can be corrected in the middle without being taken early', async () => {
		await render(InviteForm, { onsend });
		await userEvent.type(field, 'mara@acme {ArrowLeft}.example');
		await chosen();
		await userEvent.keyboard('{Tab}');
		await chosen('mara@acme.example');
	});

	test('is required, and one is enough', async () => {
		await render(InviteForm, { onsend });
		await send.click();
		expect(onsend).not.toHaveBeenCalled();
		await expect.element(field).toHaveFocus();
	});
});

describe('addresses pasted', () => {
	test('from a mail client become chips, without the names', async () => {
		await render(InviteForm, { onsend });
		await paste('"Lovelace, Ada" <ada@acme.example>; Bob <bob@acme.example>');
		await chosen('ada@acme.example', 'bob@acme.example');
		await expect.element(field).toHaveValue('');
	});

	test('above the limit stay in the field', async () => {
		await render(InviteForm, { onsend });
		await paste('a@acme.example\nb@acme.example\nc@acme.example\nd@acme.example');
		await chosen('a@acme.example', 'b@acme.example', 'c@acme.example');
		await expect.element(field).toHaveValue('d@acme.example');
		await expect.element(problem).toHaveTextContent('At most 3 addresses at a time.');
		await send.click();
		expect(onsend).not.toHaveBeenCalled();
	});

	test('in part join what was typed', async () => {
		await render(InviteForm, { onsend });
		await userEvent.type(field, 'erika@');
		await paste('acme.example');
		await expect.element(field).toHaveValue('erika@acme.example');
		await chosen();
	});
});

describe('a chip', () => {
	const open = async () => {
		await render(InviteForm, {
			onsend,
			initial: 'ada@acme.example, bob@acme.example, eve@acme.example'
		});
		await chosen('ada@acme.example', 'bob@acme.example', 'eve@acme.example');
	};

	test('is removed by its button, and the focus goes to the next', async () => {
		await open();
		await removeButton('bob@acme.example').click();
		await chosen('ada@acme.example', 'eve@acme.example');
		await expect.element(removeButton('eve@acme.example')).toHaveFocus();
		await removeButton('eve@acme.example').click();
		await expect.element(removeButton('ada@acme.example')).toHaveFocus();
		await removeButton('ada@acme.example').click();
		await chosen();
		await expect.element(field).toHaveFocus();
	});

	test('is removed by the second Backspace in the empty field, not by the first', async () => {
		await open();
		await field.click();
		await userEvent.keyboard('{Backspace}');
		await expect
			.element(page.getByText('eve@acme.example selected. Press Backspace again to remove it.'))
			.toBeInTheDocument();
		await chosen('ada@acme.example', 'bob@acme.example', 'eve@acme.example');
		await userEvent.keyboard('{Backspace}');
		await chosen('ada@acme.example', 'bob@acme.example');
		await expect.element(field).toHaveFocus();
	});

	test('opens its details, which Enter closes without sending', async () => {
		await open();
		await chipButton('bob@acme.example').click();
		await expect
			.element(page.getByRole('group'))
			.toHaveAccessibleName('Details for bob@acme.example');
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveFocus();
		await userEvent.keyboard('Bob{Enter}');
		await expect.element(page.getByRole('group')).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Bob bob@acme.example' })).toHaveFocus();
		expect(onsend).not.toHaveBeenCalled();
		await send.click();
		expect(onsend.mock.lastCall![0].names).toEqual(['', 'Bob', '']);
	});

	test('goes when the form is reset', async () => {
		await open();
		await page.getByRole('button', { name: 'Start over' }).click();
		await chosen();
		await expect.element(field).toHaveValue('');
	});
});

describe('known people', () => {
	const PEOPLE = [
		{ email: 'jan@acme.example', name: 'Jan Known' },
		{ email: 'jana@acme.example', name: 'Jana Known' }
	];
	const search = vi.fn(async (query: string, exclude: string[]) =>
		PEOPLE.filter(
			({ email, name }) =>
				name.toLowerCase().includes(query.toLowerCase()) && !exclude.includes(email)
		)
	);
	const option = (name: string) => page.getByRole('option', { name, exact: false });

	beforeEach(() => void search.mockClear());

	test('are found by name and picked by keyboard', async () => {
		await render(InviteForm, { onsend, search });
		await userEvent.type(field, 'jan known');
		await expect.element(option('Jan Known')).toBeVisible();
		await userEvent.keyboard('{ArrowDown}');
		await expect.element(option('Jan Known')).toHaveAttribute('aria-selected', 'true');
		await userEvent.keyboard('{Enter}');
		await chosen('jan@acme.example');
		await expect.element(field).toHaveValue('');
		await expect.element(field).toHaveFocus();
		expect(onsend).not.toHaveBeenCalled();
	});

	test('picked by mouse replace only what was searched for', async () => {
		await render(InviteForm, { onsend, search });
		await userEvent.type(field, 'erika@acme, jana');
		await option('Jana Known').click();
		await chosen('jana@acme.example');
		await expect.element(field).toHaveValue('erika@acme');
		await expect.element(problem).toHaveTextContent('erika@acme is not a valid email address.');
	});

	test('are put away by Escape, and one already listed is not offered', async () => {
		await render(InviteForm, { onsend, search, initial: 'jan@acme.example' });
		await userEvent.type(field, 'known');
		await expect.element(option('Jana Known')).toBeVisible();
		await expect.element(option('Jan Known')).not.toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('listbox')).not.toBeInTheDocument();
	});
});
