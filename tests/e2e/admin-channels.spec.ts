import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eventDelivery } from '../../src/lib/server/db/schema';
import { createDb } from '../../src/lib/server/db';
import { gotoAdmin, signInAsAdmin, signInAsApprover, submitAndWait } from '../helpers/admin';

const LIST = '/de/admin/settings/channels';

test('an admin adds, edits, switches off and removes a channel', async ({ page }) => {
	await signInAsAdmin(page);
	const name = `Security ${randomUUID().slice(0, 8)}`;

	await gotoAdmin(page, `${LIST}?new`);
	await expect(page.getByTestId('admin-nav-channels')).toBeVisible();
	await expect(page.getByTestId('channel-topic-requests_waiting')).toBeChecked();
	await page.getByTestId('channel-name').fill(name);
	await page.getByTestId('channel-topic-downloads').check();

	await page.getByTestId('channel-link').fill('https://hooks.slack.com/services/T0/B0/x');
	await submitAndWait(page, 'channel-create', '?/create');
	await expect(page.getByTestId('channel-error')).toContainText('kein Link zu einem Kanal');
	await expect(page.getByTestId('channel-name')).toHaveValue(name);
	await expect(page.getByTestId('channel-topic-downloads')).toBeChecked();

	await page
		.getByTestId('channel-link')
		.fill('https://teams.microsoft.com/l/channel/19%3Aabc%40thread.tacv2/Security');
	await submitAndWait(page, 'channel-create', '?/create');
	await expect(page.getByTestId('channel-error')).toContainText(
		'Dieser Dienst ist nicht verbunden'
	);

	await page.getByTestId('channel-link').fill('https://acme.slack.com/archives/C0123456789');
	await submitAndWait(page, 'channel-create', '?/create');
	await expect(page).toHaveURL(/\/admin\/settings\/channels\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('channel-link')).toHaveValue('C0123456789');
	const id = page.url().split('/').at(-1)!;

	await page.getByTestId('channel-topic-requests_waiting').uncheck();
	await submitAndWait(page, 'channel-save', '?/save');
	await expect(page.getByTestId('channel-saved')).toBeVisible();
	await page.reload();
	await expect(page.getByTestId('channel-topic-downloads')).toBeChecked();
	await expect(page.getByTestId('channel-topic-requests_waiting')).not.toBeChecked();

	const { db, close } = createDb(process.env.DATABASE_URL!);
	try {
		await db.insert(eventDelivery).values({
			endpointId: id,
			auditSeq: 0n,
			auditId: randomUUID(),
			attempts: 1,
			lastError: 'channel_unreachable',
			nextAttemptAt: new Date(Date.now() + 3_600_000)
		});
	} finally {
		await close();
	}
	await page.reload();
	await expect(page.getByTestId('endpoint-last-error')).toContainText('Der Kanal wurde nicht');
	await gotoAdmin(page, LIST);
	await expect(
		page.getByTestId(`channel-row-${id}`).getByTestId('endpoint-last-error')
	).toBeVisible();
	await gotoAdmin(page, `${LIST}/${id}`);

	await submitAndWait(page, 'endpoint-disable', '?/disable');
	await expect(page.getByTestId('endpoint-enable-skip')).toBeVisible();

	expect((await gotoAdmin(page, `/de/admin/settings/integrations/${id}`))?.status()).toBe(404);
	await gotoAdmin(page, LIST);
	const row = page.getByTestId(`channel-row-${id}`);
	await expect(row.getByTestId('channel-kind')).toHaveText('Slack');
	await expect(row).toContainText('Ein Dokument wurde heruntergeladen');

	await row.getByRole('link').click();
	await page.getByTestId('channel-delete').click();
	await submitAndWait(page, 'channel-delete-confirm', '?/delete');
	await expect(page).toHaveURL(/\/admin\/settings\/channels$/);
	await expect(page.getByTestId(`channel-row-${id}`)).toHaveCount(0);
});

test('an approver is refused and never offered the link', async ({ page }) => {
	await signInAsApprover(page);
	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-channels')).toHaveCount(0);
	expect((await gotoAdmin(page, LIST))?.status()).toBe(403);
});
