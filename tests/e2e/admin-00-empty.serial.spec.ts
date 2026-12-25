import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createControl,
	createControlGroup,
	setControlTranslation
} from '../../src/lib/server/content/controls';
import { createDb } from '../../src/lib/server/db';
import { control, controlGroup } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';

// Named to sort first: these lists are empty only on the freshly provisioned database.

test('an empty FAQ with no category leads to the categories first', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/faq');

	await expect(page.getByTestId('faq-empty')).toContainText('also legen Sie zuerst eine an');
	await page.getByTestId('faq-empty-categories').click();
	await expect(page).toHaveURL(/\/de\/admin\/faq\/categories$/);
});

test('an empty controls list offers to create the first control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls');

	await expect(page.getByTestId('controls-empty')).toBeVisible();
	await page.getByTestId('controls-empty-create').click();
	await expect(page).toHaveURL(/\/de\/admin\/controls\/new$/);
});

const EMPTY_LISTS = [
	{ path: '/de/admin/requests', testId: 'requests-empty', title: 'Noch keine Anfragen' },
	{ path: '/de/admin/grants', testId: 'grants-empty', title: 'Noch keine Freigaben' },
	{ path: '/de/admin/rules', testId: 'rules-empty', title: 'Noch keine Zugangsregeln' },
	{ path: '/de/admin/groups', testId: 'groups-empty', title: 'Noch keine Dokumentgruppen' },
	{ path: '/de/admin/agreements', testId: 'agreements-empty', title: 'Noch keine Vereinbarungen' },
	{ path: '/de/admin/requesters', testId: 'requesters-empty', title: 'Noch keine Anfragenden' },
	{
		path: '/de/admin/documents',
		testId: 'documents-no-category',
		title: 'Zuerst eine Kategorie anlegen'
	},
	{
		path: '/de/admin/documents/new',
		testId: 'document-no-category',
		title: 'Zuerst eine Kategorie anlegen'
	},
	{
		path: '/de/admin/documents/categories',
		testId: 'categories-empty',
		title: 'Noch keine Kategorien'
	},
	{
		path: '/de/admin/certifications',
		testId: 'certifications-empty',
		title: 'Noch keine Zertifizierungen'
	},
	{
		path: '/de/admin/controls/groups',
		testId: 'control-groups-empty',
		title: 'Noch keine Maßnahmengruppen'
	},
	{
		path: '/de/admin/attention',
		testId: 'attention-expiring-empty',
		title: 'Nichts läuft bald ab'
	},
	{
		path: '/de/admin/attention',
		testId: 'attention-reviews-empty',
		title: 'Keine Prüfung ist fällig'
	},
	{ path: '/de/admin/posture', testId: 'posture-empty', title: 'Noch keine Aussagen' },
	{
		path: '/de/admin/subprocessors',
		testId: 'subprocessors-empty',
		title: 'Noch keine Unterauftragsverarbeiter'
	},
	{ path: '/de/admin/faq', testId: 'faq-empty', title: 'Noch keine Antworten' },
	{
		path: '/de/admin/faq/attention',
		testId: 'attention-answers-empty',
		title: 'Noch keine Antworten'
	},
	{
		path: '/de/admin/faq/attention',
		testId: 'attention-gaps-empty',
		title: 'Keine offenen Fragen'
	},
	{ path: '/de/admin/faq/import', testId: 'import-no-categories', title: 'Noch keine Kategorie' },
	{ path: '/de/admin/faq/new', testId: 'answer-no-categories', title: 'Noch keine Kategorie' },
	{
		path: '/de/admin/faq/categories',
		testId: 'faq-categories-empty',
		title: 'Noch keine Kategorien'
	},
	{ path: '/de/admin/updates', testId: 'updates-empty', title: 'Noch keine Beiträge' },
	{ path: '/de/admin/labels', testId: 'labels-empty', title: 'Noch keine Merkmale' },
	{ path: '/de/admin/facts', testId: 'facts-empty', title: 'Noch keine Angaben' },
	{ path: '/de/admin/api-clients', testId: 'api-clients-empty', title: 'Noch keine API-Clients' },
	{ path: '/de/admin/agents', testId: 'agents-empty', title: 'Noch keine Agenten verbunden' },
	{ path: '/de/admin/agents', testId: 'agents-pending-empty', title: 'Nichts zu bestätigen' },
	{
		path: '/de/admin/settings/integrations',
		testId: 'integrations-empty',
		title: 'Noch keine Endpunkte'
	},
	{
		path: '/de/admin/settings/channels',
		testId: 'channels-empty',
		title: 'Noch keine Kanäle'
	},
	{
		path: '/de/admin/audit?action=nothing.matches.this',
		testId: 'audit-no-matches',
		title: 'Keine passenden Ereignisse'
	}
];

test('the overview with no request yet shows the empty queue and a neutral tile', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	await expect(page.getByTestId('overview-requests-empty')).toContainText('Noch keine Anfragen');
	await expect(page.getByTestId('overview-tile-waiting')).toHaveAttribute('data-tone', 'neutral');
	await expect(page.getByTestId('overview-tile-waiting')).toContainText('0');
});

test('with no standard agreement, the invite cannot offer the NDA tier and says why', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants/new');

	const reason = page.getByTestId('invite-no-default');
	await expect(reason).toContainText('Es ist keine Standardvereinbarung festgelegt');
	await expect(reason.getByRole('link')).toHaveAttribute('href', '/de/admin/settings/access');
	const nda = page.getByTestId('invite-tier-nda');
	await expect(nda).toBeDisabled();
	await expect(nda).toHaveAttribute('aria-describedby', 'invite-no-default');
	await expect(page.getByTestId('invite-tier-request')).toBeEnabled();
});

test('an approver reads the same reason without a link they could not follow', async ({ page }) => {
	await signInAsApprover(page);
	await gotoAdmin(page, '/de/admin/grants/new');

	const reason = page.getByTestId('invite-no-default');
	await expect(reason).toContainText('Es ist keine Standardvereinbarung festgelegt');
	await expect(reason.getByRole('link')).toHaveCount(0);
});

test('every empty list says what it is for, with no table', async ({ page }) => {
	await signInAsAdmin(page);

	for (const list of EMPTY_LISTS) {
		await gotoAdmin(page, list.path);
		// The state first, so the absence below is read from the rendered page.
		await expect(page.getByTestId(list.testId), list.path).toContainText(list.title);
		await expect(page.locator('table'), list.path).toHaveCount(0);
	}
});

const FIRST_ACTION = [
	{ path: '/de/admin/documents/categories', empty: 'categories-empty', prefix: 'category' },
	{ path: '/de/admin/faq/categories', empty: 'faq-categories-empty', prefix: 'category' },
	{ path: '/de/admin/controls/groups', empty: 'control-groups-empty', prefix: 'group' },
	{ path: '/de/admin/groups', empty: 'groups-empty', prefix: 'group' }
];

test('an empty category or group list carries the first action, which opens the form', async ({
	page
}) => {
	await signInAsAdmin(page);
	for (const list of FIRST_ACTION) {
		await gotoAdmin(page, list.path);
		await expect(page.getByTestId(`${list.prefix}-create-form`), list.path).toHaveCount(0);
		await page.getByTestId(`${list.prefix}-empty-create`).click();
		await expect(page.getByTestId(`${list.prefix}-create-form`), list.path).toBeVisible();
		await expect(page.getByTestId(`${list.prefix}-name-de`), list.path).toBeVisible();
	}

	for (const [path, empty, field] of [
		['/de/admin/labels', 'labels-empty', 'label-key'],
		['/de/admin/settings/integrations', 'integrations-empty', 'endpoint-url'],
		['/de/admin/settings/channels', 'channels-empty', 'channel-link']
	] as const) {
		await gotoAdmin(page, path);
		await expect(page.getByTestId(field), path).toHaveCount(0);
		await page.getByTestId(empty).getByRole('link').click();
		await expect(page.getByTestId(field), path).toBeVisible();
	}
});

// Certain only while the shared database holds no document, hence in this file.
test('the evidence picker says when there is nothing left to link', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	let groupId: string | null = null;
	try {
		groupId = await createControlGroup(db, { slug: 'empty-picker' });
		const id = await createControl(db, { slug: 'empty-picker', groupId });
		await setControlTranslation(db, id, 'de', { title: 'Leerer Picker', description: null });

		await signInAsAdmin(page);
		await gotoAdmin(page, `/de/admin/controls/${id}`);
		await page.getByTestId('evidence-add').click();
		await expect(page.getByTestId('evidence-none-left')).toHaveText('Keine weiteren Dokumente.');
	} finally {
		if (groupId) {
			await db.delete(control).where(eq(control.groupId, groupId));
			await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
		}
		await close();
	}
});
