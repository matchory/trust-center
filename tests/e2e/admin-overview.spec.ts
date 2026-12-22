import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/lib/server/db';
import { accessRequest, outboundEmail, requester } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/** A request of its own: with none at all, the table gives way to the empty state. */
async function seedRequest(): Promise<() => Promise<void>> {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const email = `overview-${randomUUID()}@nomatch-${Date.now()}.example`;
	// By address: a seeding that throws half-way has no id to give.
	const cleanup = async () => {
		try {
			await db.delete(requester).where(eq(requester.email, email));
			// An unverified request does not go with the requester.
			await db.delete(accessRequest).where(eq(accessRequest.submittedEmail, email));
			await db.delete(outboundEmail).where(eq(outboundEmail.to, email));
		} finally {
			await close();
		}
	};
	try {
		const { magicLinkToken } = await submitRequest(db, {
			email,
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
	} catch (cause) {
		await cleanup();
		throw cause;
	}
	return cleanup;
}

test('the console opens on the Overview, with its four tiles', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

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

	// Every admin path starts with /admin, so a prefix match would mark this entry too.
	await gotoAdmin(page, '/en/admin/grants');
	await expect(entry).not.toHaveAttribute('aria-current', 'page');
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Grants');
});

test('the Overview carries its attention and portal panels', async ({ page }) => {
	// Other specs add rows, so an all-clear overview cannot be asserted here.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-attention')).toBeVisible();
	await expect(page.getByTestId('overview-portal')).toBeVisible();
});

test('the Overview says the archive is off, not up to date, on the default deployment', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-archive')).toHaveText('Off');
});

test('the embedded table keeps its segment across a reload', async ({ page }) => {
	const cleanup = await seedRequest();
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin');

		await page.getByTestId('overview-requests-segment-decided').click();
		await expect(page).toHaveURL(/\?requests=decided$/);

		await page.reload();
		// `true`, not `page`: that is what `SegmentedFilter` sets.
		await expect(page.getByTestId('overview-requests-segment-decided')).toHaveAttribute(
			'aria-current',
			'true'
		);
	} finally {
		await cleanup();
	}
});

test('the embedded table links out to the full queue', async ({ page }) => {
	const cleanup = await seedRequest();
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin');

		await page.getByTestId('overview-requests-all').click();
		await expect(page).toHaveURL(/\/en\/admin\/requests$/);
	} finally {
		await cleanup();
	}
});
