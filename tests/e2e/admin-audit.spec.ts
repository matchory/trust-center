import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';

test('an admin reads the audit log and narrows it by action', async ({ page }) => {
	// Signing in is itself an audited event, so the log is never empty here and
	// the action asserted on below is one this test just caused.
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/audit');
	await expect(page.getByRole('heading', { name: 'Audit-Log' })).toBeVisible();
	const unfiltered = await page.getByTestId(/^audit-[0-9a-f-]{36}$/).count();
	expect(unfiltered).toBeGreaterThan(0);

	// Who acted is a word, never the stored actor type (`staff`, `api-token`).
	await expect(page.getByTestId('audit-filter-actor').locator('option[value="staff"]')).toHaveText(
		'Team'
	);
	await expect(
		page.getByTestId('audit-filter-actor').locator('option[value="api-token"]')
	).toHaveText('API-Token');

	await page.getByTestId('audit-filter-action').fill('staff.login.succeeded');
	await page.getByTestId('audit-filter-apply').click();

	// The filter is in the URL, which is what makes a filtered view shareable.
	await expect(page).toHaveURL(/[?&]action=staff\.login\.succeeded/);

	const actions = page.getByTestId(/^audit-action-/);
	await expect(actions.first()).toBeVisible();
	for (const text of await actions.allTextContents()) {
		// Trimmed: the tone badge's glyph is a sibling node ahead of the action
		// text, and Svelte keeps the whitespace between them as a text node.
		expect(text.trim()).toBe('staff.login.succeeded');
	}

	// A filter matching nothing says so, rather than claiming the log is new,
	// and draws no table over nothing.
	await gotoAdmin(page, '/de/admin/audit?action=nothing.matches.this');
	await expect(page.getByTestId('audit-no-matches')).toContainText('Keine passenden Ereignisse');
	await expect(page.getByTestId(/^audit-action-/)).toHaveCount(0);
	await expect(page.locator('table')).toHaveCount(0);
});

// The link leaves the field with no value rather than an empty one. That once
// became the text "undefined" as the field's default, shown by the next reset.
test('clearing the filter empties its fields and keeps what is typed next', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');
	const action = page.getByTestId('audit-filter-action');
	await expect(action).toHaveValue('staff.login.succeeded');

	await page.getByTestId('audit-filters').getByRole('link').click();
	await expect(page).toHaveURL(/\/admin\/audit$/);
	await expect(action).toHaveValue('');
	await action.fill('getippt');
	await page.getByTestId('audit-filters').evaluate((form: HTMLFormElement) => form.reset());
	await expect(action).toHaveValue('');
});

test('the log pages forward again, and the newest page offers no Newer', async ({ page }) => {
	// Three events of this test's own, paged under an action filter: other
	// workers append to the log while this runs, and an event takes its `seq`
	// at insert but is seen only at commit, so one committing late can land
	// between any two cursors read from the whole log (SEQ-ORDER-GAPS). Under
	// the filter nothing else can.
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

	// Below the second-newest event, so the only row on screen is the third.
	// Newer points just above that row and drops `before`, and the page it leads
	// to starts at the second, which is what its own Older link points below.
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

	// A cursor is not proof there is anything newer: a `before` above every
	// event is the newest page. The rows have to arrive before the absence of
	// Newer means anything.
	await gotoAdmin(page, `/de/admin/audit?action=${action}&before=9223372036854775807`);
	await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/)).toHaveCount(3);
	await expect(page.getByTestId('audit-newer')).toHaveCount(0);
});

test('the nav scrolls while the org and user blocks stay put', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	// This replaces an assertion that the sidebar seated every entry without
	// scrolling, which cost a day to establish and is now deliberately false:
	// 20 entries with icons and German labels do not fit at 1440x900, and
	// §7.2 makes the nav a scroll region rather than a rhythm to tune. Do not
	// "fix" this back to a height comparison — it would fail by design.
	//
	// What replaces it is the property that made the old assertion worth
	// having: the last entry must be reachable. Playwright's toBeVisible()
	// passes for an element scrolled out of an overflow container, which is
	// how two entries stayed clipped through thirteen task reviews and a green
	// suite, so reaching it is asserted by scrolling to it and comparing
	// positions rather than by visibility.
	// `nav.admin-nav`, not `getByRole('navigation')`: the top bar's breadcrumb
	// is a second <nav> (spec §7.3), so the bare role is a strict-mode
	// violation. The class is the right anchor anyway — every assertion below
	// is about the computed overflow of the element the scrollbar styling
	// attaches to, and an aria-label is a translated string that may change.
	const nav = page.locator('nav.admin-nav');
	const last = page.getByTestId('admin-nav-audit');
	const org = page.getByTestId('admin-org');
	const footer = page.getByTestId('staff-email');

	const orgBefore = await org.boundingBox();
	const footerBefore = await footer.boundingBox();

	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport();

	// The org and footer blocks are grid siblings of <nav>, outside the scroll
	// region it establishes — a future restructure that nests either of them
	// inside the scrolling nav (rather than beside it) fails here.
	expect((await org.boundingBox())?.y).toBeCloseTo(orgBefore!.y, 0);
	expect((await footer.boundingBox())?.y).toBeCloseTo(footerBefore!.y, 0);

	// And the nav really is the thing that scrolled, rather than the page.
	expect(await nav.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

	// The check above is not enough on its own: per the CSS Overflow spec,
	// `overflow-y: hidden` still establishes a scroll container that answers
	// programmatic scrolling — scrollIntoViewIfNeeded() and a direct scrollTop
	// assignment both use that machinery — while giving a human no scrollbar
	// and no wheel affordance. A revert or a typo landing on `hidden` instead
	// of `auto` would pass the scrollTop check above and still leave the audit
	// log unreachable, which is exactly the bug that survived thirteen reviews
	// and a green suite last time.
	//
	// Two more checks follow, answering two different questions. Computed
	// style asks "is this configured to offer a scrollbar" — cheap, but
	// circular, since it re-reads the same class this commit wrote, and would
	// not catch a change that kept `overflow-y: auto` while the container
	// stopped actually overflowing. The wheel gesture after it asks "does this
	// scroll for a human" — the property that actually matters, independent of
	// what the class string says.
	//
	// `auto` exactly, not merely "not hidden": `visible` would also fail a
	// real scrollTop check for the same programmatic-scroll reason, so it is
	// worth ruling out here too. (An `offsetWidth`/`clientWidth` gap from the
	// painted scrollbar this task adds was tried as a behavioural check first
	// — measured 207/207 even under this correct configuration, because this
	// Chromium renders an overlay-style scrollbar that reserves no layout
	// width regardless of `scrollbar-width`. That is why the wheel gesture
	// below, not a layout measurement, is the behavioural check.)
	expect(await nav.evaluate((node) => getComputedStyle(node).overflowY)).toBe('auto');

	// Reset to the top first so there is somewhere for the wheel to travel,
	// then poll rather than read once immediately after: the wheel's scroll is
	// asynchronous, so a bare `evaluate` right after `mouse.wheel()` can
	// observe the pre-scroll value.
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

	// The nav hides what the route refuses — the approver sees the triage
	// queue it is there for, and no audit link at all.
	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-audit')).toHaveCount(0);

	const response = await gotoAdmin(page, '/de/admin/audit');
	expect(response?.status()).toBe(403);
	// Refused in `handle`, and sent on to the console's refusal page, which
	// renders in the shell with the way back.
	await expect(page).toHaveURL(/\/de\/admin\/refused\?from=audit$/);
	await expect(page.getByTestId('admin-error')).toContainText(
		'Ihre Rolle umfasst den Bereich „Audit-Log“ nicht.'
	);
	await expect(page.getByTestId('admin-error-back')).toHaveAttribute('href', '/de/admin');
});

test('the ledger tones an action by what happened, and copies a record', async ({ page }) => {
	// §9.4. A staff sign-in is the one event every run of this spec produces, so
	// it is the row to assert on — `signInAsAdmin` wrote it a moment ago.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');

	const row = page.locator('[data-testid^="audit-action-"]').first();
	// `staff.login.succeeded`, with a dot — the verb is `succeeded`, which is
	// what `auditTone` reads and why this row is `ok`. Its sibling
	// `staff.login_failed` uses an underscore and is a different verb entirely;
	// both are in `META_KEYS` and neither spelling is a typo.
	await expect(row).toHaveText('staff.login.succeeded');
	// The tone, read off `Badge`'s own attribute rather than off a class name:
	// a class is a styling detail and would make this a test of Tailwind.
	await expect(row).toHaveAttribute('data-tone', 'ok');

	// A5: *this record is immutable, copying it is the only action available.*
	// The chevron is at the left of the row and what it opens is a full-width
	// sub-row, so the toggle and the panel are two elements — the `<details>`
	// holds no content of its own, and the CSS rule that reveals the sub-row is
	// keyed on `[open]`.
	const toggle = page.locator('[data-testid^="audit-details-"]').first();
	const expanded = page.locator('[data-testid$="-expanded"]').first();
	await expect(expanded).toBeHidden();
	await toggle.locator('summary').click();
	await expect(expanded).toBeVisible();
	await expect(expanded.getByTestId(/^audit-immutable-/)).toBeVisible();

	// The copy button is the page's only JavaScript and must degrade, so what is
	// asserted is that the JSON is selectable text either way.
	await expect(expanded.locator('pre')).toContainText('{');
});

test('the subject column reads as a sentence, in single-line rows', async ({ page }) => {
	// A5-1 and A5-2, which are one defect: the build drew a subject *type* over a
	// raw uuid, and the wrapped uuid is what kept these rows off §9.4's 32px.
	// Phase 5's `density` prop was already right; nothing but this fixes the
	// height.
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');

	const subject = page.getByTestId(/^audit-subject-/).first();
	// A positive assertion, not an absence. `toHaveCount(0)` against a uuid
	// pattern is satisfied the instant it is evaluated and would pass whatever
	// the server did — CLAUDE.md records what that cost. So: the sentence has to
	// *arrive*, and only then is it asserted not to be a uuid.
	await expect(subject).toBeVisible();
	await expect(subject).toHaveText(/\S/);
	await expect(subject).not.toHaveText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);

	// The German catalog, because this deployment runs `LOCALES=de,en` and the
	// sentence is translated while the action name beside it deliberately is not
	// (§9.4). German word order is why these are per-verb templates and not one
	// frame — and why they are **preterite**: the cell truncates, so the perfect
	// `hat sich angemeldet` would park the verb where it gets cut first. The
	// first German capture of this screen read `… hat die Anfrage von p.kowalski@…`
	// with `genehmigt` gone.
	await expect(subject).toContainText('meldete sich an');

	// What this catches is a wrapped cell, which adds a whole line (~48px and
	// up), so the bound sits between that and one line rather than at A5's 32px.
	// The console's type scale has since grown past 32 (DataTable's
	// `CELL_PADDING` note), and rasterising differs by platform: CI's Linux drew
	// this row at 33.56px against a bound of 33, a failure about fonts, not wraps.
	const row = page.locator('tbody tr').first();
	const box = await row.boundingBox();
	expect(box!.height).toBeLessThan(40);
});

// Operations spec §Audit attribution: an event a person made through an agent
// names the agent's host beside the person, and says that its address and
// browser are the agent's connection, not the person's.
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
	const row = page.locator('tbody tr').first();
	await expect(row).toContainText('through agent claude.ai');
	// The sentence names the agent, not the person in person.
	await expect(row.getByTestId(/^audit-subject-/)).toContainText('(claude.ai)');
	await expect(row.getByTestId(/^audit-subject-/)).toContainText('the agent of');
	await page.locator('[data-testid^="audit-details-"]').first().locator('summary').click();
	await expect(page.locator('[data-testid$="-expanded"]').first()).toContainText(
		'IP address and browser are the agent’s, not the person’s.'
	);
});
