import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { expectAccessible } from '../helpers/a11y';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	document as documentTable,
	documentCategory,
	documentTranslation,
	requester
} from '../../src/lib/server/db/schema';
import { seedDocument, seedRequest, seedRequester } from '../setup/fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';
import { drawnText } from '../helpers/pdf';

test('the dashboard renders its panels for an approver', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/insights');

	for (const name of [
		'Aktivität',
		'Von der Anfrage zum Zugang',
		'Zeit bis zur Entscheidung',
		'Wann Anfragen eingehen',
		'Am häufigsten heruntergeladen',
		'Am häufigsten angefragt',
		'Unternehmen'
	]) {
		await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
	}
	await expect(page.getByTestId('insights-requests')).toBeVisible();
	await expect(page.getByTestId('activity-grants')).toBeVisible();
	await expect(page.getByTestId('dashboard-funnel').locator('.lc-bar')).toHaveCount(4);

	const arrivals = page.getByTestId('insights-arrivals');
	await arrivals.locator('.lc-tooltip-rect').first().hover();
	await expect(page.locator('.lc-tooltip-root')).toContainText(/\d{2}:00: \d+ Anfragen?/);

	// Selecting a legend item leaves only its series drawn.
	const requests = page.getByTestId('activity-requests');
	await expect(requests.locator('.lc-bars')).toHaveCount(3);
	await page.getByRole('button', { name: /^Abgelehnt/ }).click();
	await expect(requests.locator('.lc-bars')).toHaveCount(1);
});

test('a chart is shown as a table and served as CSV', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/insights?window=7');

	const view = page.getByTestId('view-requests');
	await expect(view.getByTestId('activity-requests')).toBeVisible();
	await view.getByTestId('view-requests-toggle').click();
	const table = view.getByTestId('view-requests-table');
	await expect(table).toBeVisible();
	// Seven days back from now reach into an eighth calendar day.
	await expect(table.locator('tbody tr')).toHaveCount(8);
	await expect(table.locator('thead th')).toHaveText([
		'Period',
		'Approved',
		'Denied',
		'No decision'
	]);
	await view.getByTestId('view-requests-toggle').click();
	await expect(view.getByTestId('activity-requests')).toBeVisible();

	const href = await view.getByTestId('view-requests-csv').getAttribute('href');
	expect(href).toContain('/en/admin/insights/export/requests?window=7');
	const csv = await page.request.get(href!);
	expect(csv.status()).toBe(200);
	expect(csv.headers()['content-type']).toContain('text/csv');
	expect(csv.headers()['content-disposition']).toContain('insights-requests-7-days.csv');
	const lines = (await csv.text()).trim().split(/\r?\n/);
	expect(lines[0]).toBe('"start","approved","denied","open"');
	expect(lines).toHaveLength(9);

	for (const metric of [
		'downloads',
		'grants',
		'funnel',
		'decisions',
		'arrivals',
		'top-downloads',
		'demand',
		'companies'
	]) {
		const response = await page.request.get(`/en/admin/insights/export/${metric}?window=7`);
		expect(response.status(), metric).toBe(200);
	}
	expect((await page.request.get('/en/admin/insights/export/nothing')).status()).toBe(404);
	expect(
		(await page.request.get('/en/admin/insights/export/requests?tz=Mars/Olympus')).status()
	).toBe(200);
});

test('the help of a card opens on hover and stays open on a click', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/insights?window=7');

	const icon = page.getByTestId('requests-how');
	const panel = page.getByTestId('requests-how-panel');
	const elsewhere = page.getByRole('heading', { level: 1 });

	await expect(icon).toHaveAccessibleName('Requests: How this is counted');
	await expect(panel).toBeHidden();
	await icon.hover();
	await expect(panel).toBeInViewport({ ratio: 1 });
	await expect(panel).toContainText('counted in the period it was submitted in');
	// `panel.hover()` may scroll, which takes the icon from under the pointer and closes the panel.
	const { x, y, width, height } = (await panel.boundingBox())!;
	await page.mouse.move(x + width / 2, y + height / 2);
	await page.waitForTimeout(400);
	await expect(panel).toBeVisible();
	await elsewhere.hover();
	await expect(panel).toBeHidden();

	await icon.hover();
	await expect(panel).toBeVisible();
	await icon.click();
	await elsewhere.hover();
	await page.waitForTimeout(400);
	await expect(panel).toBeVisible();
	await expectAccessible(page);
	await page.getByTestId('downloads-how').hover();
	await page.waitForTimeout(400);
	await expect(panel).toBeVisible();
	await page.getByTestId('downloads-how').click();
	await expect(page.getByTestId('downloads-how-panel')).toBeVisible();
	await expect(panel).toBeHidden();
	await icon.click();
	await expect(panel).toBeVisible();
	await icon.click();
	await expect(panel).toBeHidden();

	await elsewhere.hover();
	await icon.focus();
	await page.keyboard.press('Enter');
	await expect(panel).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();
});

test('a range that is not over yet shows no trend of its totals', async ({ page }) => {
	const day = (offset: number) =>
		new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
	await signInAsApprover(page);
	await gotoAdmin(page, `/en/admin/insights?from=${day(-3)}&to=${day(3)}`);

	await page.getByTestId('insights-requests-how').click();
	await expect(page.getByTestId('insights-requests-how-panel')).toContainText(
		'In the 7 days before'
	);
	for (const tile of ['insights-requests', 'insights-downloads']) {
		await expect(page.getByTestId(tile).locator('[data-trend]')).toHaveCount(0);
	}
});

test('the address holds the range, the timezone and the filters', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(
		page,
		'/en/admin/insights?from=2021-03-01&to=2021-03-07&tz=Europe%2FBerlin&company=acme.example'
	);

	await expect(page.getByTestId('insights-from')).toHaveValue('2021-03-01');
	await expect(page.getByTestId('insights-to')).toHaveValue('2021-03-07');
	await expect(page.getByTestId('insights-timezone')).toHaveValue('Europe/Berlin');
	await expect(page.getByTestId('insights-company')).toHaveValue('acme.example');
	await expect(page.getByText(/both days included, in Europe\/Berlin\./)).toBeVisible();
	const trend = page.getByTestId('insights-requests').locator('[data-trend]');
	await expect(trend).toHaveAttribute('data-trend', 'flat');
	await page.getByTestId('insights-requests-how').click();
	await expect(page.getByTestId('insights-requests-how-panel')).toContainText(
		'In the 7 days before: 0.'
	);
	await page.keyboard.press('Escape');

	const week = await page.getByTestId('dashboard-window-7').getAttribute('href');
	expect(week).toContain('window=7');
	expect(week).toContain('company=acme.example');
	expect(week).toContain('tz=Europe%2FBerlin');
	expect(week).not.toContain('from=');

	await page.getByTestId('insights-tier').selectOption('nda');
	await page.getByTestId('insights-apply').click();
	await expect(page).toHaveURL(/tier=nda/);
	await expect(page).toHaveURL(/from=2021-03-01/);
	await expect(page.getByTestId('insights-tier')).toHaveValue('nda');

	await page.getByTestId('insights-compare').click();
	await expect(page).toHaveURL(/compare=off/);
	await expect(page.getByTestId('insights-compare')).not.toHaveAttribute('aria-current');
	await expect(trend).toHaveCount(0);

	// Applying kept the timezone for this browser: an address that names none gets it.
	await gotoAdmin(page, '/en/admin/insights');
	await expect(page).toHaveURL(/tz=Europe%2FBerlin/);
	await expect(page.getByTestId('insights-timezone')).toHaveValue('Europe/Berlin');

	// A link made in UTC shows what its sender saw. The marks are drawn once the page has mounted.
	await gotoAdmin(page, '/en/admin/insights?window=7');
	await expect(page.getByTestId('activity-requests').locator('button[data-mark]')).toHaveCount(8);
	await expect(page).toHaveURL(/\/insights\?window=7$/);
	await expect(page.getByTestId('insights-timezone')).toHaveValue('UTC');
});

test('a mark that counted nothing opens a list that says nothing matches', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/requests?from=2019-03-01&to=2019-03-07&bucket=2019-03-02');
	await expect(page.getByTestId('requests-narrowed')).toBeVisible();
	await expect(page.getByTestId('request-none')).toBeVisible();
	await expect(page.getByTestId('requests-empty')).toHaveCount(0);
});

test.describe('in a browser set to another timezone', () => {
	test.use({ timezoneId: 'America/New_York' });

	test('the page offers the reader’s timezone once, and counts in it', async ({ page }) => {
		await signInAsApprover(page);
		await gotoAdmin(page, '/en/admin/insights');

		await expect(page.getByTestId('insights-timezone')).toHaveValue('UTC');
		await page.getByTestId('insights-timezone-yours').click();
		await expect(page).toHaveURL(/tz=America%2FNew_York/);
		await expect(page.getByTestId('insights-timezone')).toHaveValue('America/New_York');
		await expect(page.getByText('Per day, in America/New_York.')).toBeVisible();
		await expect(page.getByTestId('insights-timezone-yours')).toHaveCount(0);
	});

	for (const width of [1600, 1280, 1024]) {
		test(`the figures stay in place while the page starts, ${width} wide`, async ({ page }) => {
			await signInAsApprover(page);
			await page.setViewportSize({ width, height: 900 });
			const top = async () => (await page.getByTestId('insights-requests').boundingBox())!.y;

			await page.route('**/*.js', (route) => route.abort());
			await page.goto('/en/admin/insights?window=7');
			const before = await top();
			await page.unroute('**/*.js');

			await gotoAdmin(page, '/en/admin/insights?window=7');
			await expect(page.getByTestId('insights-timezone-yours')).toBeVisible();
			await expect(page.getByTestId('insights-timezone').locator('option')).not.toHaveCount(1);
			expect(await top()).toBe(before);
		});
	}
});

test('a mark leads to the requests it counted, by keyboard, and says what the list leaves out', async ({
	page
}) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const suffix = randomUUID().slice(0, 8);
	const slug = `drill-${suffix}`;
	const requesterId = await seedRequester(db, { email: `a@drill-${suffix}.example` });
	const documentId = await seedDocument(db, { slug, tier: 'request' });
	const listed = await seedRequest(db, { requesterId });
	const elsewhere = await seedRequest(db, { requesterId });
	const [unverified] = await db
		.insert(accessRequest)
		.values({ status: 'unverified', submittedEmail: `b@drill-${suffix}.example` })
		.returning({ id: accessRequest.id });
	await db.insert(accessRequestDocument).values([
		{ requestId: listed, documentId },
		{ requestId: unverified!.id, documentId }
	]);
	try {
		await signInAsApprover(page);
		await gotoAdmin(page, `/en/admin/insights?window=7&document=${documentId}`);
		await expect(page.getByTestId('insights-requests')).toContainText('2');

		const marks = page.getByTestId('activity-requests').locator('button[data-mark]');
		await expect(marks).toHaveCount(8);
		await marks.first().focus();
		await page.keyboard.press('End');
		await expect(marks.last()).toBeFocused();
		await expect(page.locator('.lc-tooltip-root')).toBeVisible();
		await page.keyboard.press('ArrowLeft');
		await expect(marks.nth(6)).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Enter');

		await expect(page).toHaveURL(/\/en\/admin\/requests\?.*bucket=\d{4}-\d\d-\d\d/);
		await expect(page.getByTestId('requests-narrowed')).toContainText(`Names the document ${slug}`);
		await expect(page.getByTestId(`request-${listed}`)).toBeVisible();
		await expect(page.locator('[data-testid^="request-status-"]')).toHaveCount(1);
		await expect(page.getByTestId('requests-narrowed-unverified')).toContainText(
			'1 more request in this selection never confirmed'
		);

		await page.getByTestId('requests-narrowed-clear').click();
		await expect(page.getByTestId(`request-${elsewhere}`)).toBeVisible();
	} finally {
		await db
			.delete(accessRequest)
			.where(inArray(accessRequest.id, [listed, elsewhere, unverified!.id]));
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await db.delete(requester).where(eq(requester.id, requesterId));
		await close();
	}
});

async function withDownload(run: (documentId: string, slug: string) => Promise<void>) {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const slug = `drill-dl-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'public' });
	await recordEvent(db, {
		action: 'document.downloaded',
		actor: { type: 'system', id: null },
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, tier: 'public', watermarked: false }
	});
	try {
		await run(documentId, slug);
	} finally {
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await close();
	}
}

test('a download bar leads an admin to the audit log, narrowed to the document', async ({
	page
}) => {
	await withDownload(async (documentId, slug) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/insights?window=7&document=${documentId}`);
		// The buttons are for the keyboard and let the pointer through to the bar under them.
		const bars = page.getByTestId('insights-top-downloads');
		await expect(bars.locator('button[data-mark]')).toHaveCount(1);
		await bars.locator('.lc-tooltip-rect').first().click();

		await expect(page).toHaveURL(/\/en\/admin\/audit\?action=document\.downloaded&since=/);
		await expect(page.getByTestId('audit-filter-notes')).toContainText(slug);
		await expect(page.locator('[data-testid^="audit-action-"]')).toHaveCount(1);
	});
});

test('a download bar is no button for an approver, who cannot read the audit log', async ({
	page
}) => {
	await withDownload(async (documentId) => {
		await signInAsApprover(page);
		await gotoAdmin(page, `/en/admin/insights?window=7&document=${documentId}`);
		const bars = page.getByTestId('insights-top-downloads').locator('[data-mark]');
		await expect(bars).toHaveCount(1);
		await expect(bars).toHaveAttribute('role', 'img');
	});
});

test('a chart also gives its figures as text', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/en/admin/insights');

	const funnel = page.getByRole('table', { name: 'From request to access' });
	await expect(funnel.getByRole('row')).toHaveCount(4);
	await expect(funnel.getByRole('row', { name: /^Submitted \d+$/ })).toBeAttached();

	await gotoAdmin(page, '/en/admin/insights?tier=nda');
	await expect(funnel.getByRole('row')).toHaveCount(3);
	await expect(funnel.getByRole('row', { name: /^Email confirmed/ })).toHaveCount(0);
});

test.describe('the chart library', () => {
	const chunk = () => {
		const manifest = JSON.parse(
			readFileSync('.svelte-kit/output/client/.vite/manifest.json', 'utf8')
		) as Record<string, { file: string }>;
		return manifest['src/lib/components/charts/layerchart.ts']!.file;
	};

	for (const path of ['/en/admin', '/en/admin/insights', '/en/admin/audit']) {
		test(`${path} fetches it after hydration, and nothing moves when it arrives`, async ({
			page
		}) => {
			await signInAsAdmin(page);

			let arrive = () => {};
			const held = new Promise<void>((resolve) => (arrive = resolve));
			await page.route(`**/${chunk()}`, async (route) => {
				await held;
				await route.continue();
			});
			const response = await gotoAdmin(page, path);
			expect(await response!.text()).not.toContain(chunk());
			expect(response!.headers()['link'] ?? '').not.toContain(chunk());

			const chart = page.getByTestId(
				path.endsWith('audit') ? 'audit-frequency' : 'activity-requests'
			);
			await expect(chart.getByTestId('chart-placeholder')).toBeVisible();
			const before = await chart.boundingBox();

			arrive();
			await expect(chart.locator('.lc-axis').first()).toBeVisible();
			await expect(chart.getByTestId('chart-placeholder')).toHaveCount(0);
			expect(await chart.boundingBox()).toEqual(before);
			await expect(chart.locator('[data-mark]').first()).toBeAttached();
		});
	}

	test('charts that cannot load say so, and the page works without them', async ({ page }) => {
		await signInAsApprover(page);
		await page.route(`**/${chunk()}`, (route) => route.abort());
		await gotoAdmin(page, '/en/admin/insights?window=7');

		const view = page.getByTestId('view-requests');
		const failed = view.getByTestId('chart-failed');
		await expect(failed).toContainText('The chart could not be loaded.');
		await expect(view.getByTestId('activity-requests').getByRole('img')).toHaveCount(0);
		await expectAccessible(page);

		await view.getByTestId('view-requests-toggle').click();
		await expect(view.getByTestId('view-requests-table').locator('tbody tr')).toHaveCount(8);
		const href = await view.getByTestId('view-requests-csv').getAttribute('href');
		expect((await page.request.get(href!)).status()).toBe(200);
		await view.getByTestId('view-requests-toggle').click();

		await page.unroute(`**/${chunk()}`);
		await failed.getByRole('button', { name: 'Reload page' }).click();
		await expect(view.locator('.lc-axis').first()).toBeVisible();
		await expect(page.getByTestId('chart-failed')).toHaveCount(0);
	});
});

test.describe('east of UTC', () => {
	test.use({ timezoneId: 'Pacific/Auckland' });

	test('both activity charts name the same days', async ({ page }) => {
		await signInAsApprover(page);
		await gotoAdmin(page, '/en/admin');

		const days = (chart: string) =>
			page.getByTestId(chart).locator('.lc-axis-tick-label').filter({ hasText: /[a-z]/i });
		await expect(days('activity-requests').first()).toBeVisible();
		const named = await days('activity-requests').allTextContents();
		expect(named.length).toBeGreaterThan(1);
		await expect(days('activity-downloads')).toHaveText(named);
	});
});

test('an admin sees the report link on a company page', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/companies/acme.example');

	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toBeVisible();
});

test('a company’s downloads are named by title, in the reader’s language', async ({ page }) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const suffix = randomUUID().slice(0, 8);
	const slug = `bericht-${suffix}`;
	const domain = `${suffix}.example`;
	const requesterId = await seedRequester(db, { email: `a@${domain}` });
	const documentId = await seedDocument(db, { slug, tier: 'request' });
	await db.insert(documentTranslation).values([
		{ documentId, locale: 'de', title: `Prüfbericht ${suffix}`, summary: null },
		{ documentId, locale: 'en', title: `Audit report ${suffix}`, summary: null }
	]);
	await recordEvent(db, {
		action: 'document.downloaded',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, version: 1 }
	});
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/companies/${domain}`);
		await expect(page.getByText(`Audit report ${suffix}`)).toBeVisible();
		await gotoAdmin(page, `/de/admin/companies/${domain}`);
		await expect(page.getByText(`Prüfbericht ${suffix}`)).toBeVisible();
	} finally {
		await db.delete(documentTable).where(eq(documentTable.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		await db.delete(requester).where(eq(requester.id, requesterId));
		await close();
	}
});

test('an approver does not see the report link on a company page', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/companies/acme.example');

	// The heading first: the link's absence alone holds before the page has rendered.
	await expect(page.getByRole('heading', { name: 'acme.example', level: 1 })).toBeVisible();
	await expect(page.getByTestId('company-report')).toHaveCount(0);
});

test('the access report is a PDF naming the company, for an admin', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.request.get('/de/admin/companies/acme.example/report');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('application/pdf');
	// Whitespace is collapsed: a sentence that wraps arrives with a newline inside it.
	const text = (await drawnText(await response.body())).replace(/\s+/g, ' ');
	expect(text).toContain('acme.example');
	expect(text).toContain('the requesters known at this domain');
	expect(text).toContain('Agreement acceptances');
	expect(text).toContain('the agreement acceptances attributed to them');
	expect(text).not.toContain('does not include agreement acceptances');
});

test('the access report endpoint refuses an approver hitting the URL directly', async ({
	page
}) => {
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/companies/acme.example/report');
	expect(response.status()).toBe(403);
});

test('the audit CSV export returns text/csv for an admin', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.request.get('/de/admin/audit/export');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('text/csv');
});

test('the audit CSV export refuses an approver', async ({ page }) => {
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/audit/export');
	expect(response.status()).toBe(403);
});
