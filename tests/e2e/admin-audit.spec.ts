import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

test('an admin reads the audit log and narrows it by action', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/audit');
	await expect(page.getByRole('heading', { name: 'Audit-Log' })).toBeVisible();
	const unfiltered = await page.getByTestId(/^audit-[0-9a-f-]{36}$/).count();
	expect(unfiltered).toBeGreaterThan(0);

	await expect(page.getByTestId('audit-filter-actor').locator('option[value="staff"]')).toHaveText(
		'Team'
	);
	await expect(
		page.getByTestId('audit-filter-actor').locator('option[value="service"]')
	).toHaveText('API-Client');

	await page.getByTestId('audit-filter-action').fill('staff.login.succeeded');
	await page.getByTestId('audit-filter-apply').click();

	await expect(page).toHaveURL(/[?&]action=staff\.login\.succeeded/);

	const actions = page.getByTestId(/^audit-action-/);
	await expect(actions.first()).toBeVisible();
	for (const text of await actions.allTextContents()) {
		// Trimmed: Svelte keeps the whitespace after the badge's glyph.
		expect(text.trim()).toBe('staff.login.succeeded');
	}

	await gotoAdmin(page, '/de/admin/audit?action=nothing.matches.this');
	await expect(page.getByTestId('audit-no-matches')).toContainText('Keine passenden Ereignisse');
	await expect(page.getByTestId(/^audit-action-/)).toHaveCount(0);
	await expect(page.locator('table')).toHaveCount(0);
});

test('the chart counts the events over time, and a bar narrows the log to its day', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit');

	const chart = page.getByTestId('audit-frequency');
	await expect(chart.locator('.lc-bar')).toHaveCount(30);

	await chart.locator('.lc-tooltip-rect').last().click();

	const today = new Date().toISOString().slice(0, 10);
	await expect(page).toHaveURL(new RegExp(`[?&]from=${today}&to=${today}`));
	await expect(chart.locator('.lc-bar')).toHaveCount(24);
	await expect(page.getByTestId('audit-filter-from')).toHaveValue(today);

	// The filter knows days only: an hour offers nothing to select.
	await expect(page.getByText('Ereignisse im Zeitverlauf').first()).toBeVisible();
	await expect(page.getByText('Wählen Sie einen Balken')).toHaveCount(0);
	const url = page.url();
	await chart.locator('.lc-tooltip-rect').first().click();
	await expect(page).toHaveURL(url);
});

test('a bar at the edge of the range stays inside it', async ({ page }) => {
	await signInAsAdmin(page);
	const now = new Date();
	const day = (back: number) =>
		new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
	await gotoAdmin(page, `/de/admin/audit?from=${day(120)}`);

	const chart = page.getByTestId('audit-frequency');
	await expect(page.getByText('Wählen Sie einen Balken')).toBeVisible();
	await chart.locator('.lc-tooltip-rect').last().click();

	await expect(page.getByTestId('audit-filter-to')).toHaveValue(day(0));

	// Auckland's first day begins on the day before it in UTC.
	const zoned = `from=${day(5)}&to=${day(-1)}&tz=Pacific/Auckland`;
	await gotoAdmin(page, `/de/admin/audit?${zoned}`);
	await expect(page.getByText(/, in Pacific\/Auckland\. Wählen Sie/)).toBeVisible();
	await chart.locator('.lc-tooltip-rect').first().click();
	await expect(page.getByTestId('audit-filter-to')).toHaveValue(day(5));
	await expect(page.getByTestId('audit-filter-from')).toHaveValue(day(5));
	await expect(page).toHaveURL(/tz=Pacific(\/|%2F)Auckland/);
});

test('the log pages forward again, and the newest page offers no Newer', async ({ page }) => {
	// Under a filter of its own: an event takes its `seq` at insert but shows at commit, so another
	// worker's could land between two cursors.
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const action = `test.paging-${randomUUID().slice(0, 8)}`;
	const { db, close } = createDb(databaseUrl);
	let seqs: string[];
	try {
		for (let index = 0; index < 3; index += 1) {
			await recordEvent(db, {
				action,
				actor: { type: 'system', id: null },
				subjectType: 'test',
				subjectId: `paging-${index}`
			});
		}
		const rows = await db
			.select({ seq: auditEvent.seq })
			.from(auditEvent)
			.where(eq(auditEvent.action, action))
			.orderBy(desc(auditEvent.seq));
		seqs = rows.map((row) => row.seq.toString());
	} finally {
		await close();
	}
	expect(seqs).toHaveLength(3);
	const [, second, third] = seqs;

	await signInAsAdmin(page);

	await gotoAdmin(page, `/de/admin/audit?action=${action}&before=${second}`);
	await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/)).toHaveCount(1);
	const newer = page.getByTestId('audit-newer');
	await expect(newer).toHaveText('Neuere Ereignisse');
	await expect(newer).toHaveAttribute('href', `?action=${action}&after=${third}`);

	await newer.click();
	await expect(page).toHaveURL(new RegExp(`[?&]after=${third}$`));
	await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/)).toHaveCount(2);
	await expect(page.getByTestId('audit-older')).toHaveAttribute(
		'href',
		`?action=${action}&before=${second}`
	);

	// The rows first: only then does Newer's absence mean anything.
	await gotoAdmin(page, `/de/admin/audit?action=${action}&before=9223372036854775807`);
	await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/)).toHaveCount(3);
	await expect(page.getByTestId('audit-newer')).toHaveCount(0);
});

test('the nav scrolls while the org and user blocks stay put', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	// Scrolled to, since `toBeVisible` passes for an element scrolled out of its container.
	const nav = page.locator('nav.admin-nav');
	const last = page.getByTestId('admin-nav-audit');
	const org = page.getByTestId('admin-org');
	const footer = page.getByTestId('staff-email');

	const orgBefore = await org.boundingBox();
	const footerBefore = await footer.boundingBox();

	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport();

	expect((await org.boundingBox())?.y).toBeCloseTo(orgBefore!.y, 0);
	expect((await footer.boundingBox())?.y).toBeCloseTo(footerBefore!.y, 0);

	expect(await nav.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

	// `hidden` also scrolls by script, but gives a person no scrollbar and no wheel.
	expect(await nav.evaluate((node) => getComputedStyle(node).overflowY)).toBe('auto');

	// The wheel scrolls asynchronously, so its effect is polled for.
	await nav.evaluate((node) => {
		node.scrollTop = 0;
	});
	const navBox = await nav.boundingBox();
	await page.mouse.move(navBox!.x + navBox!.width / 2, navBox!.y + navBox!.height / 2);
	await page.mouse.wheel(0, 200);
	await expect.poll(() => nav.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});

test('an approver is refused the audit log and is not offered it in the nav', async ({ page }) => {
	await signInAsApprover(page);

	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-audit')).toHaveCount(0);

	const response = await gotoAdmin(page, '/de/admin/audit');
	expect(response?.status()).toBe(403);
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=audit$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst den Bereich „Audit-Log“ nicht.'
	);
	await expect(page.getByTestId('admin-error-back')).toHaveAttribute('href', '/de/admin');
});

test('the ledger tones an action by what happened, and copies a record', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');

	const row = page.locator('[data-testid^="audit-action-"]').first();
	await expect(row).toHaveText('staff.login.succeeded');
	await expect(row).toHaveAttribute('data-tone', 'ok');

	const toggle = page.locator('[data-testid^="audit-details-"]').first();
	const expanded = page.locator('[data-testid$="-expanded"]').first();
	await expect(expanded).toBeHidden();
	await toggle.locator('summary').click();
	await expect(expanded).toBeVisible();
	await expect(expanded.getByTestId(/^audit-immutable-/)).toBeVisible();

	await expect(expanded.locator('pre')).toContainText('{');
});

test('the subject column reads as a sentence, in single-line rows', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');

	const subject = page.getByTestId(/^audit-subject-/).first();
	// The sentence has to arrive first: a bare absence would hold at once.
	await expect(subject).toBeVisible();
	await expect(subject).toHaveText(/\S/);
	await expect(subject).not.toHaveText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);

	await expect(subject).toContainText('meldete sich an');

	// Between one line (up to 34px, by platform font) and a wrapped one (48px).
	const row = page.locator('tbody tr[data-testid^="audit-"]').first();
	const box = await row.boundingBox();
	expect(box!.height).toBeLessThan(40);
});

test('an event made through an agent names the agent beside the person', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const action = `test.through-agent-${randomUUID().slice(0, 8)}`;
	const { db, close } = createDb(databaseUrl);
	try {
		await recordEvent(db, {
			action,
			actor: {
				type: 'staff',
				id: randomUUID(),
				via: { grantId: randomUUID(), clientHost: 'claude.ai' }
			},
			subjectType: 'test',
			subjectId: 'through-agent'
		});
	} finally {
		await close();
	}

	await signInAsAdmin(page);
	await gotoAdmin(page, `/en/admin/audit?action=${action}`);
	const row = page.locator('tbody tr[data-testid^="audit-"]').first();
	await expect(row).toContainText('through agent claude.ai');
	await expect(row.getByTestId(/^audit-subject-/)).toContainText('(claude.ai)');
	await expect(row.getByTestId(/^audit-subject-/)).toContainText('the agent of');
	await page.locator('[data-testid^="audit-details-"]').first().locator('summary').click();
	await expect(page.locator('[data-testid$="-expanded"]').first()).toContainText(
		'IP address and browser are the agent’s, not the person’s.'
	);
});
