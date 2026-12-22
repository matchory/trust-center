import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover, submitAndWait } from '../helpers/admin';

test('an admin creates, edits and deletes an endpoint', async ({ page }) => {
	await signInAsAdmin(page);

	const host = `hooks-${randomUUID().slice(0, 8)}.example.test`;
	await gotoAdmin(page, '/de/admin/settings/integrations');
	await expect(page.getByRole('heading', { name: 'Anbindungen' })).toBeVisible();

	await expect(page.getByTestId('endpoint-url')).toHaveCount(0);
	await page.getByTestId('endpoint-new').click();
	await page.getByTestId('endpoint-name').fill('Ops Teams channel');
	await page.getByTestId('endpoint-url').fill(`https://${host}/webhook/abc?secret=shh`);
	await page.getByTestId('endpoint-format').selectOption('teams');
	await page.getByTestId('endpoint-patterns').fill('access_request.pending\naccess_grant.revoked');
	await submitAndWait(page, 'endpoint-create', '?/create');
	await expect(page.getByTestId('endpoint-url')).toHaveCount(0);

	const row = page.locator('[data-testid^="endpoint-row-"]').filter({ hasText: host });
	await expect(row).toHaveCount(1);
	await expect(row.getByTestId('endpoint-host')).toHaveText(host);
	await expect(row.getByTestId('endpoint-format-name')).toHaveText('Microsoft Teams');
	await expect(page.locator('body')).not.toContainText('secret=shh');

	await row.getByRole('link').click();
	await expect(page).toHaveURL(/\/admin\/settings\/integrations\/[0-9a-f-]{36}$/);

	await expect(page.getByTestId('endpoint-url')).toHaveValue(/secret=shh/);

	await page.getByTestId('endpoint-name').fill('Renamed channel');
	await page.getByTestId('endpoint-patterns').fill('document.downloaded');
	await submitAndWait(page, 'endpoint-save', '?/save');
	await expect(page.getByTestId('endpoint-saved')).toBeVisible();

	await expect(page.getByTestId('endpoint-secret')).toHaveCount(0);
	await submitAndWait(page, 'endpoint-reveal', '?/reveal');
	await expect(page.getByTestId('endpoint-secret')).toHaveText(/^[0-9a-f]{64}$/);

	await expect(page.getByTestId('endpoint-reveal')).toBeVisible();
	await expect(page.getByTestId('endpoint-test')).toHaveCount(0);

	await expect(page.getByTestId('endpoint-format').locator('option:checked')).toHaveText(
		'Microsoft Teams'
	);

	await page.getByTestId('endpoint-name').fill('Typed, not saved');
	await page.getByTestId('endpoint-rotate').click();
	await expect(page.getByTestId('endpoint-rotate-confirm')).toBeVisible();
	await expect(
		page.getByText('Bis zur nächsten Erneuerung tragen Nachrichten zusätzlich eine Signatur')
	).toBeVisible();
	await submitAndWait(page, 'endpoint-rotate-confirm', '?/rotate');
	await expect(page.getByTestId('endpoint-secret-version')).toBeVisible();
	await expect(page.getByTestId('endpoint-name')).toHaveValue('Typed, not saved');
	await page.getByTestId('endpoint-name').fill('Renamed channel');

	await page.getByTestId('endpoint-url').fill('https://user:pass@example.test/hook');
	await submitAndWait(page, 'endpoint-save', '?/save');
	await expect(page.getByTestId('endpoint-error')).toBeVisible();

	await page.getByTestId('endpoint-delete').click();
	await expect(
		page.getByText('„Renamed channel“ erhält danach keine Ereignisse mehr')
	).toBeVisible();
	await submitAndWait(page, 'endpoint-delete-confirm', '?/delete');
	await expect(page).toHaveURL(/\/admin\/settings\/integrations$/);
	await expect(
		page.locator('[data-testid^="endpoint-row-"]').filter({ hasText: host })
	).toHaveCount(0);
});

test('an approver is refused and never offered the link', async ({ page }) => {
	await signInAsApprover(page);

	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-integrations')).toHaveCount(0);

	const response = await gotoAdmin(page, '/de/admin/settings/integrations');
	expect(response?.status()).toBe(403);
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=settings\/integrations$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst den Bereich „Anbindungen“ nicht.'
	);
	await expect(page.getByTestId('admin-error-back')).toHaveAttribute('href', '/de/admin');
});

test('the audit sink panel reports a deployment with no sink honestly', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/integrations');

	const panel = page.getByTestId('auditsink-panel');
	await expect(panel).toBeVisible();

	await expect(page.getByTestId('auditsink-off')).toBeVisible();
	await expect(panel.getByTestId('auditsink-row-s3')).toBeVisible();
	await expect(panel.getByTestId('auditsink-row-syslog')).toBeVisible();
	await expect(panel.getByTestId('auditsink-unconfigured').first()).toBeVisible();

	await expect(panel.getByTestId('auditsink-row-s3')).toContainText('Objektspeicher (S3)');
	await expect(panel.getByTestId('auditsink-row-syslog')).toContainText('Syslog-Server');

	// The off notice above has arrived, so this absence is read from the rendered panel.
	await expect(panel.getByTestId('auditsink-coverage')).toHaveCount(0);

	await expect(page.getByTestId('admin-nav-auditsink-backlog')).toHaveCount(0);

	// The one form is the left-out-events check, which changes nothing.
	await expect(panel.locator('form')).toHaveCount(1);
	await expect(panel.locator('form')).toHaveAttribute('action', '?/checkGaps');
	await expect(panel.locator('button')).toHaveCount(1);
	await expect(panel.getByTestId('auditsink-gaps-off')).toBeVisible();

	await panel.getByTestId('auditsink-gaps-check').click();
	await expect(panel.getByTestId('auditsink-gaps-none')).toHaveText(
		'Die Prüfung hat keine fehlenden Ereignisse gefunden.'
	);
});
