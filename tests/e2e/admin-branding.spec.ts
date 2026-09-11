import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the contrast readout answers as the operator picks a colour', async ({ page }) => {
	// §9.6's one new mechanism, and §2.4's reason for it: an operator choosing a
	// brand colour cannot see that it fails on their own portal until somebody
	// with low vision cannot read it.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const readout = page.getByTestId('branding-contrast');
	await expect(readout).toBeVisible();

	// Near-black on the default light surface passes comfortably.
	await page.getByTestId('branding-primary-color').fill('#111111');
	await expect(readout).toHaveAttribute('data-passes', 'true');
	await expect(readout).toContainText(':1');

	// A pale yellow cannot carry text on white, and the readout has to say so
	// rather than showing a number nobody reads.
	await page.getByTestId('branding-primary-color').fill('#ffee88');
	await expect(readout).toHaveAttribute('data-passes', 'false');
});

test('discard returns the form to what is saved', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const name = page.getByTestId('branding-organization-name');
	const saved = await name.inputValue();
	await name.fill('Discarded GmbH');

	await page.getByTestId('branding-discard').click();

	// A navigation, not a client-side reset: what comes back is the server's
	// answer, which is the only thing that can be trusted to be what is saved.
	await expect(page.getByTestId('branding-organization-name')).toHaveValue(saved);
});

test('the page says what branding does not affect', async ({ page }) => {
	// The load-bearing half of §9.6's static copy. It is true only while the
	// console's accent is a `--ui-` token and the operator's is `--tc-`, which
	// `tests/unit/theme-tokens.test.ts` is what actually enforces.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await expect(page.getByTestId('branding-affects')).toContainText('Konsole');
});
