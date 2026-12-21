import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { createDb } from '../../src/lib/server/db';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * One verified request, so the embedded table has a queue to segment: with no
 * request at all it gives way to the queue's empty state, and which other
 * spec has made one by the time this runs is not something to rely on.
 */
async function seedRequest(): Promise<void> {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	try {
		const { magicLinkToken } = await submitRequest(db, {
			email: `overview-${randomUUID()}@nomatch-${Date.now()}.example`,
			name: 'E2E Person',
			company: 'Acme',
			justification: null,
			documentIds: [],
			tiers: ['request'],
			locale: 'de',
			linkTtlMinutes: 60
		});
		const outcome = await verifyRequest(db, {
			token: magicLinkToken,
			ip: null,
			ua: null,
			locale: 'de',
			grantTtlDays: 30
		});
		if (!outcome.ok) throw new Error(`fixture request not verified: ${JSON.stringify(outcome)}`);
	} finally {
		await close();
	}
}

test('the console opens on the Overview, with its four tiles', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	// No longer a redirect: phase 2 parked /admin at Insights and said this
	// phase takes it back (spec §9.8).
	await expect(page).toHaveURL(/\/en\/admin$/);

	await expect(page.getByTestId('overview-tile-waiting')).toBeVisible();
	await expect(page.getByTestId('overview-tile-grants')).toBeVisible();
	await expect(page.getByTestId('overview-tile-expiring')).toBeVisible();
	await expect(page.getByTestId('overview-tile-blocked')).toBeVisible();
});

test('the Overview is a nav entry, and it is current only on itself', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	const entry = page.getByTestId('admin-nav-admin');
	await expect(entry).toBeVisible();
	await expect(entry).toHaveAttribute('aria-current', 'page');

	// Every admin path starts with /admin, so this is the one entry a prefix
	// match gets wrong — in the nav and in the breadcrumb alike.
	await gotoAdmin(page, '/en/admin/grants');
	await expect(entry).not.toHaveAttribute('aria-current', 'page');
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Grants');
});

test('the Overview carries its attention and portal panels', async ({ page }) => {
	// Asserted as the panels *arriving*. The e2e database gains rows as other
	// specs run, so "nothing is wrong" is not a state this suite can guarantee
	// — the empty branch is covered by the integration case instead.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-attention')).toBeVisible();
	await expect(page.getByTestId('overview-portal')).toBeVisible();
});

test('the Overview says the archive is off, not up to date, on the default deployment', async ({
	page
}) => {
	// The e2e deployment sets no AUDIT_SINK_* variables. "Nothing is behind"
	// was once the sentence here too, which is not true of an archive that is
	// not archiving.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-archive')).toHaveText('Off');
});

test('the embedded table keeps its segment across a reload', async ({ page }) => {
	// §11: segment state lives in the query string, which is the point of
	// putting it there — the view is shareable and survives a reload.
	await seedRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-segment-decided').click();
	await expect(page).toHaveURL(/\?requests=decided$/);

	await page.reload();
	// `true`, not `page`: `SegmentedFilter` marks its selected pill
	// `aria-current="true"`, and the assertion follows the component rather
	// than what the call site intended.
	await expect(page.getByTestId('overview-requests-segment-decided')).toHaveAttribute(
		'aria-current',
		'true'
	);
});

test('the embedded table links out to the full queue', async ({ page }) => {
	await seedRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-all').click();
	await expect(page).toHaveURL(/\/en\/admin\/requests$/);
});
