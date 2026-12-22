import { eq, like } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	certification,
	control,
	postureStatement
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

const suffix = Date.now().toString(36);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
const answerCategories: string[] = [];

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await db.delete(postureStatement).where(like(postureStatement.slug, `hosting-${suffix}%`));
	await db.delete(certification).where(eq(certification.slug, `soc-2-${suffix}`));
	await db.delete(control).where(like(control.slug, `taken-%-${suffix}`));
	await deleteAnswerCategories(db, answerCategories);
	await closeDb();
});

test('an id that is not an id is a page that does not exist, for every editor', async ({
	page
}) => {
	await signInAsAdmin(page);

	for (const section of ['faq', 'controls', 'documents', 'updates', 'rules', 'groups']) {
		const response = await page.goto(`/en/admin/${section}/not-an-id`);
		expect(response?.status(), section).toBe(404);
	}

	const unknown = await page.goto('/en/admin/faq/00000000-0000-4000-8000-000000000000');
	expect(unknown?.status()).toBe(404);
});

test('a form for a record that is gone changes nothing and records nothing', async ({ page }) => {
	await signInAsAdmin(page);
	const gone = '00000000-0000-4000-8000-000000000001';
	const headers = { origin: 'http://localhost:4173' };

	const removed = await page.request.post(`/en/admin/faq/${gone}?/remove`, {
		// Without this an action answers with its JSON envelope and a 200.
		headers: { ...headers, accept: 'text/html' },
		form: {},
		maxRedirects: 0
	});
	expect(removed.status()).toBe(303);

	const saved = await page.request.post(`/en/admin/faq/${gone}?/saveMeta`, {
		headers: { ...headers, accept: 'text/html' },
		form: {
			slug: 'gone-answer',
			categoryId: '00000000-0000-4000-8000-000000000002',
			tier: 'request',
			position: '0'
		}
	});
	expect(saved.status()).toBe(404);

	expect(await db.select().from(auditEvent).where(eq(auditEvent.subjectId, gone))).toHaveLength(0);
});

test('an admin can publish a control and see it on the portal', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/controls/groups');
	await page.getByTestId('group-name-de').fill(`Zugriffskontrolle ${suffix}`);
	await submitAndWait(page, 'group-create', '?/create');
	await expect(
		page.getByTestId(`group-row-zugriffskontrolle-${suffix}`).locator('input[name="name.de"]')
	).toHaveValue(`Zugriffskontrolle ${suffix}`);

	await gotoAdmin(page, '/de/admin/controls/new');
	await page.getByTestId('control-title').fill(`ctl-${suffix}`);
	await page.getByTestId('control-group').selectOption({ label: `Zugriffskontrolle ${suffix}` });
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/controls\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('translation-title-de')).toHaveValue(`ctl-${suffix}`);

	await page.getByTestId('translation-title-de').fill('Mehr-Faktor-Authentifizierung');
	await page.getByTestId('control-status-implemented').click();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('control-status-implemented')).toHaveText('Umgesetzt');
	await expect(page.getByTestId('control-status-not_applicable')).toHaveText('Nicht anwendbar');

	await page.goto('/de/controls');
	await expect(page.getByTestId(`control-ctl-${suffix}`)).toBeVisible();
	await expect(page.getByTestId(`control-ctl-${suffix}`)).toContainText('Umgesetzt');
	await expect(page.getByTestId(`control-ctl-${suffix}`)).toContainText(
		'Mehr-Faktor-Authentifizierung'
	);
});

test('an admin can publish a certification and see its badge on the landing page', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/certifications/new');
	await page.getByTestId('certification-framework').fill(`ISO/IEC 27001:2022 ${suffix}`);
	await page.getByTestId('certification-scope').fill('Betrieb der Plattform');
	await page.getByTestId('certification-issuer').fill('TÜV Süd');
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/certifications\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('translation-scope-de')).toHaveValue('Betrieb der Plattform');

	await submitAndWait(page, 'publish-toggle', '?/setPublished');

	await page.goto('/de');
	await expect(page.getByTestId(`certification-iso-iec-27001-2022-${suffix}`)).toBeVisible();
	await expect(page.getByTestId(`certification-iso-iec-27001-2022-${suffix}`)).toContainText(
		'ISO/IEC 27001:2022'
	);
	await expect(page.getByTestId(`certification-iso-iec-27001-2022-${suffix}`)).toContainText(
		'Geprüft von TÜV Süd.'
	);
});

test('a certificate document that no longer exists is refused beside its field', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/certifications/new');
	await page.getByTestId('certification-framework').fill(`SOC 2 ${suffix}`);
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/certifications\/[0-9a-f-]{36}$/);

	await page.getByTestId('certification-document').evaluate((select) => {
		const option = document.createElement('option');
		option.value = '00000000-0000-4000-8000-000000000000';
		select.append(option);
		(select as HTMLSelectElement).value = option.value;
	});
	// A pick made by script does not fire `input`.
	await page.getByTestId('certification-document').dispatchEvent('input');
	await submitAndWait(page, 'save-bar-save', '?/save');

	await expect(
		page
			.locator('label', { has: page.getByTestId('certification-document') })
			.getByText('Dieses Dokument gibt es nicht mehr. Wählen Sie ein anderes.')
	).toBeVisible();
});

test('a control group that no longer exists is refused beside its field', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls/new');
	await page.getByTestId('control-title').fill(`control-missing-${suffix}`);
	await page.getByTestId('control-group').evaluate((select) => {
		const option = document.createElement('option');
		option.value = '00000000-0000-4000-8000-000000000000';
		select.append(option);
		(select as HTMLSelectElement).value = option.value;
	});
	await page.getByTestId('save-bar-save').click();

	await expect(
		page
			.locator('label', { has: page.getByTestId('control-group') })
			.getByText('Diese Gruppe gibt es nicht mehr. Wählen Sie eine andere.')
	).toBeVisible();
});

test('an admin can publish a subprocessor and see it on the portal', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/subprocessors/new');
	await page.getByTestId('subprocessor-name').fill(`Hetzner ${suffix}`);
	await page.getByTestId('subprocessor-legal-entity').fill('Hetzner Online GmbH');
	await page.getByTestId('subprocessor-country').fill('DE');
	await page.getByTestId('subprocessor-region').fill('EU');
	await page.getByTestId('subprocessor-create').click();
	await expect(page).toHaveURL(/\/admin\/subprocessors\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-purpose-de').fill('Hosting der Anwendung');
	await page.getByTestId('translation-datacategories-de').fill('Sämtliche Kundendaten');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await page.getByTestId('subprocessor-published').check();
	await submitAndWait(page, 'subprocessor-save-meta', '?/saveMeta');

	await page.goto('/de/subprocessors');
	const row = page.getByTestId(`subprocessor-hetzner-${suffix}`);
	await expect(row).toBeVisible();
	await expect(row).toContainText('Hosting der Anwendung');
	await expect(row).toContainText('Deutschland');
});

test('an answer stays off the FAQ until it is published on the public tier', async ({ page }) => {
	answerCategories.push(
		await insertAnswerCategory(db, `infrastructure-${suffix}`, {
			slug: `infrastructure-${suffix}`,
			names: { de: `Infrastruktur ${suffix}`, en: `Infrastructure ${suffix}` }
		})
	);
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/faq/new');
	await page.getByTestId('answer-question').fill(`faq-${suffix}`);
	await page.getByTestId('answer-answer').fill('In Deutschland, bei Hetzner.');
	await page.getByTestId('answer-category').selectOption({ label: `Infrastruktur ${suffix}` });
	await page.getByTestId('answer-create').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('translation-answer-de')).toHaveValue(
		'In Deutschland, bei Hetzner.'
	);

	await page.goto('/de/faq');
	await expect(page.getByTestId(`answer-faq-${suffix}`)).toHaveCount(0);

	await page.goBack();
	const editor = page.url();
	await page.getByTestId('answer-published').check();
	await submitAndWait(page, 'answer-save-meta', '?/saveMeta');
	await page.goto('/de/faq');
	await expect(page.getByTestId(`answer-faq-${suffix}`)).toHaveCount(0);

	// Loaded afresh: history would offer the form with a version that save made stale.
	await gotoAdmin(page, editor);
	await page.getByTestId('answer-tier').selectOption('public');
	await submitAndWait(page, 'answer-save-meta', '?/saveMeta');

	await page.goto('/de/faq');
	const section = page.getByTestId(`faq-category-infrastructure-${suffix}`);
	await expect(section.getByRole('heading')).toHaveText(`Infrastruktur ${suffix}`);
	await expect(section.getByTestId(`answer-faq-${suffix}`)).toContainText(
		'In Deutschland, bei Hetzner.'
	);
});

test('an update reaches the feed only once it carries a publication date', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/updates/new');
	await page.getByTestId('update-title').fill(`upd-${suffix}`);
	await page.getByTestId('update-body').fill('Wir haben Hetzner aufgenommen.');
	await page.getByTestId('update-kind').selectOption('advisory');
	await page.getByTestId('update-create').click();
	await expect(page).toHaveURL(/\/admin\/updates\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('Neuer Unterauftragsverarbeiter');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await page.goto('/de/updates');
	await expect(page.getByTestId(`update-upd-${suffix}`)).toHaveCount(0);

	await page.goBack();
	await page.getByTestId('update-published-at').fill('2026-06-01T09:00');
	await submitAndWait(page, 'update-save-meta', '?/saveMeta');

	await page.goto('/de/updates');
	await expect(page.getByTestId(`update-upd-${suffix}`)).toContainText(
		'Neuer Unterauftragsverarbeiter'
	);
});

test('an update text past the bound is refused with a message naming its locale', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/updates/new');
	await page.getByTestId('update-title').fill(`upd-long-${suffix}`);
	await page.getByTestId('update-body').fill('Kurz genug.');
	await page.getByTestId('update-kind').selectOption('advisory');
	await page.getByTestId('update-create').click();
	await expect(page).toHaveURL(/\/admin\/updates\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('Zu lang');
	await page.getByTestId('translation-body-de').fill('x'.repeat(20_001));
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await expect(page.getByTestId('translation-too-long')).toBeVisible();
	await expect(page.getByTestId('translation-too-long')).toContainText('de');
});

test('an admin writes a posture statement and the audit log names it in words', async ({
	page
}) => {
	const label = `Hosting ${suffix}`;
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/posture/new');
	await page.getByTestId('posture-label').fill(label);
	await page.getByTestId('posture-statement').fill('Nur Deutschland. Keine Übermittlung.');
	await page.getByTestId('save-bar-save').click();
	await expect(page).toHaveURL(/\/admin\/posture\/[0-9a-f-]{36}$/);

	const slugInput = page.locator('input[name="slug"]');
	await expect(slugInput).toHaveValue(`hosting-${suffix}`);
	await page.getByTestId('address-edit').click();
	await slugInput.fill('Hosting Neu!');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('error-slug')).toBeVisible();
	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, page.url());
	await expect(slugInput).toHaveValue(`hosting-${suffix}`);

	await expect(page.getByTestId('translation-label-de')).toHaveValue(label);
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('translation-label-en').fill('Hosting');
	await page.getByTestId('translation-statement-en').fill('Germany only. No transfer.');
	await page.getByTestId('posture-status-current').click();
	await page.getByTestId('posture-link-kind-section').click();
	await page.getByTestId('posture-link-section').selectOption('faq');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await submitAndWait(page, 'publish-toggle', '?/setPublished');

	// `URL` parses this, but the database's `LIKE 'https://%'` refuses it.
	await page.getByTestId('posture-link-kind-url').click();
	await page.getByTestId('posture-link-url').fill('HTTPS://example.com');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(
		page.getByText('Geben Sie eine Webadresse ein, die mit https:// beginnt.')
	).toBeVisible();
	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('posture-link-section')).toHaveValue('faq');

	await gotoAdmin(page, '/de/admin/posture');
	const row = page.getByTestId('posture-section-shown').getByRole('row').filter({ hasText: label });
	await expect(row).toContainText('Aktuell');
	await expect(row).toContainText('Ein Bereich des Portals: Häufige Fragen');

	await gotoAdmin(page, '/de/admin/audit?action=posture.published');
	await expect(
		page.getByTestId(/^audit-subject-/).filter({ hasText: `die Aussage „${label}“` })
	).toBeVisible();

	await gotoAdmin(page, '/de/admin/posture');
	await row.getByRole('link', { name: label }).click();
	await openConfirm(page, 'delete');
	await page.getByTestId('delete-confirm').click();
	await expect(page).toHaveURL(/\/admin\/posture$/);
	await expect(page.getByRole('row').filter({ hasText: label })).toHaveCount(0);
});

test('an address another control already uses is refused beside the field, saying so', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls/groups');
	await page.getByTestId('group-name-de').fill(`Adressen ${suffix}`);
	await submitAndWait(page, 'group-create', '?/create');

	for (const which of ['a', 'b']) {
		await gotoAdmin(page, '/de/admin/controls/new');
		await page.getByTestId('control-title').fill(`taken-${which}-${suffix}`);
		await page.getByTestId('control-group').selectOption({ label: `Adressen ${suffix}` });
		await page.getByTestId('save-bar-save').click();
		await expect(page).toHaveURL(/\/admin\/controls\/[0-9a-f-]{36}$/);
	}

	const slugInput = page.locator('input[name="slug"]');
	await expect(slugInput).toHaveValue(`taken-b-${suffix}`);
	await page.getByTestId('address-edit').click();
	await slugInput.fill(`taken-a-${suffix}`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByText('Diese Webadresse ist bereits vergeben.')).toBeVisible();

	await slugInput.fill('Nicht Erlaubt!');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(
		page.getByText('Verwenden Sie nur Kleinbuchstaben, Ziffern und Bindestriche.')
	).toBeVisible();
});
