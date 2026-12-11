import { eq, like } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, certification, postureStatement } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

const suffix = Date.now().toString(36);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	// The posture test deletes its own row through the console; this is the
	// backstop for a run that failed before it got there.
	await db.delete(postureStatement).where(like(postureStatement.slug, `post-${suffix}%`));
	await db.delete(certification).where(eq(certification.slug, `cert-missing-${suffix}`));
	await closeDb();
});

test('an id that is not an id is a page that does not exist, for every editor', async ({
	page
}) => {
	await signInAsAdmin(page);

	// Every record route is declared `[id=uuid]`. Before that, a malformed id
	// reached a uuid column and the editor answered 500 with a cast error.
	for (const section of ['faq', 'controls', 'documents', 'updates', 'rules', 'groups']) {
		const response = await page.goto(`/en/admin/${section}/not-an-id`);
		expect(response?.status(), section).toBe(404);
	}

	// And an id nothing has is the same answer.
	const unknown = await page.goto('/en/admin/faq/00000000-0000-4000-8000-000000000000');
	expect(unknown?.status()).toBe(404);
});

test('a form for a record that is gone changes nothing and records nothing', async ({ page }) => {
	await signInAsAdmin(page);
	const gone = '00000000-0000-4000-8000-000000000001';
	const headers = { origin: 'http://localhost:4173' };

	// A second submit of a delete, or a tab left open after one. The log is
	// append-only, so neither may add an event for something that did not happen.
	const removed = await page.request.post(`/en/admin/faq/${gone}?/remove`, {
		// As a browser's native form post asks: without it an action answers
		// with its JSON envelope and a 200.
		headers: { ...headers, accept: 'text/html' },
		form: {},
		maxRedirects: 0
	});
	expect(removed.status()).toBe(303);

	const saved = await page.request.post(`/en/admin/faq/${gone}?/saveMeta`, {
		headers: { ...headers, accept: 'text/html' },
		form: { slug: 'gone-answer', category: 'security', visibility: 'internal', position: '0' }
	});
	expect(saved.status()).toBe(404);

	expect(await db.select().from(auditEvent).where(eq(auditEvent.subjectId, gone))).toHaveLength(0);
});

test('an admin can publish a control and see it on the portal', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/controls/groups');
	await page.getByTestId('group-slug').fill(`grp-${suffix}`);
	await page.getByTestId('group-name-de').fill('Zugriffskontrolle');
	await submitAndWait(page, 'group-create', '?/create');
	await expect(
		page.getByTestId(`group-row-grp-${suffix}`).locator('input[name="name.de"]')
	).toHaveValue('Zugriffskontrolle');

	await gotoAdmin(page, '/de/admin/controls/new');
	await page.getByTestId('control-slug').fill(`ctl-${suffix}`);
	await page.getByTestId('control-group').selectOption({ label: 'Zugriffskontrolle' });
	await page.getByTestId('control-create').click();
	await expect(page).toHaveURL(/\/admin\/controls\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('Mehr-Faktor-Authentifizierung');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await page.getByTestId('control-status').selectOption('implemented');
	await page.getByTestId('control-published').check();
	await submitAndWait(page, 'control-save-meta', '?/saveMeta');
	// Status is a word on the console too, never the stored `implemented`.
	await expect(page.getByTestId('control-status-badge')).toHaveText('Umgesetzt');
	await expect(
		page.getByTestId('control-status').locator('option[value="not_applicable"]')
	).toHaveText('Nicht zutreffend');

	await page.goto('/de/controls');
	await expect(page.getByTestId(`control-ctl-${suffix}`)).toBeVisible();
	await expect(page.getByTestId(`control-ctl-${suffix}`)).toContainText('Umgesetzt');
});

test('an admin can publish a certification and see its badge on the landing page', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/certifications/new');
	await page.getByTestId('certification-slug').fill(`cert-${suffix}`);
	await page.getByTestId('certification-framework').fill('ISO/IEC 27001:2022');
	await page.getByTestId('certification-issuer').fill('TÜV Süd');
	await page.getByTestId('certification-create').click();
	await expect(page).toHaveURL(/\/admin\/certifications\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-scope-de').fill('Betrieb der Plattform');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await page.getByTestId('certification-published').check();
	await submitAndWait(page, 'certification-save-meta', '?/saveMeta');

	await page.goto('/de');
	await expect(page.getByTestId(`certification-cert-${suffix}`)).toBeVisible();
	// The home page's panel names the auditor; the scope sentence stays with the
	// documents and controls (spec §6.2).
	await expect(page.getByTestId(`certification-cert-${suffix}`)).toContainText(
		'ISO/IEC 27001:2022'
	);
	await expect(page.getByTestId(`certification-cert-${suffix}`)).toContainText(
		'Geprüft von TÜV Süd.'
	);
});

// A document deleted after the page loaded: the save is refused beside the
// field that named it, not as a form-level error (`OPS-FK-MISS-FIELD`).
test('a certificate document that no longer exists is refused beside its field', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/certifications/new');
	await page.getByTestId('certification-slug').fill(`cert-missing-${suffix}`);
	await page.getByTestId('certification-framework').fill('SOC 2');
	await page.getByTestId('certification-create').click();
	await expect(page).toHaveURL(/\/admin\/certifications\/[0-9a-f-]{36}$/);

	// The option a page loaded before its document was deleted.
	await page.getByTestId('certification-document').evaluate((select) => {
		const option = document.createElement('option');
		option.value = '00000000-0000-4000-8000-000000000000';
		select.append(option);
		(select as HTMLSelectElement).value = option.value;
	});
	await submitAndWait(page, 'certification-save-meta', '?/saveMeta');

	await expect(
		page
			.locator('label', { has: page.getByTestId('certification-document') })
			.getByText('Dieses Dokument gibt es nicht mehr. Wählen Sie ein anderes.')
	).toBeVisible();
});

// The same for a control's group: refused beside the group, where it used to
// read as a malformed slug.
test('a control group that no longer exists is refused beside its field', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls/new');
	await page.getByTestId('control-slug').fill(`control-missing-${suffix}`);
	await page.getByTestId('control-group').evaluate((select) => {
		const option = document.createElement('option');
		option.value = '00000000-0000-4000-8000-000000000000';
		select.append(option);
		(select as HTMLSelectElement).value = option.value;
	});
	await page.getByTestId('control-create').click();

	await expect(
		page
			.locator('label', { has: page.getByTestId('control-group') })
			.getByText('Diese Gruppe gibt es nicht mehr. Wählen Sie eine andere.')
	).toBeVisible();
});

test('an admin can publish a subprocessor and see it on the portal', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/subprocessors/new');
	await page.getByTestId('subprocessor-slug').fill(`sub-${suffix}`);
	await page.getByTestId('subprocessor-name').fill('Hetzner Online GmbH');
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
	const row = page.getByTestId(`subprocessor-sub-${suffix}`);
	await expect(row).toBeVisible();
	await expect(row).toContainText('Hosting der Anwendung');
	// Rendered through Intl.DisplayNames in the visitor's locale, not as "DE".
	await expect(row).toContainText('Deutschland');
});

test('an answer stays off the FAQ until it is made public', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/faq/new');
	await page.getByTestId('answer-slug').fill(`faq-${suffix}`);
	await page.getByTestId('answer-category').fill('infrastructure');
	await page.getByTestId('answer-create').click();
	await expect(page).toHaveURL(/\/admin\/faq\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-question-de').fill('Wo werden die Daten gehostet?');
	await page.getByTestId('translation-answer-de').fill('In Deutschland, bei Hetzner.');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	// Answers start internal, so a translated answer is still not on the portal.
	await page.goto('/de/faq');
	await expect(page.getByTestId(`answer-faq-${suffix}`)).toHaveCount(0);

	await page.goBack();
	await page.getByTestId('answer-visibility').selectOption('public');
	await submitAndWait(page, 'answer-save-meta', '?/saveMeta');

	await page.goto('/de/faq');
	await expect(page.getByTestId(`answer-faq-${suffix}`)).toContainText(
		'In Deutschland, bei Hetzner.'
	);
});

test('an update reaches the feed only once it carries a publication date', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/updates/new');
	await page.getByTestId('update-slug').fill(`upd-${suffix}`);
	await page.getByTestId('update-kind').selectOption('advisory');
	await page.getByTestId('update-create').click();
	await expect(page).toHaveURL(/\/admin\/updates\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('Neuer Unterauftragsverarbeiter');
	await page.getByTestId('translation-body-de').fill('Wir haben Hetzner aufgenommen.');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	// A translated post with no date is still a draft.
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

// The console set no bound on an update's text before the operation did; a
// refusal the page showed nowhere left the operator with nothing saved and
// nothing said.
test('an update text past the bound is refused with a message naming its locale', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/updates/new');
	await page.getByTestId('update-slug').fill(`upd-long-${suffix}`);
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
	const slug = `post-${suffix}`;
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/posture/new');
	await page.getByTestId('posture-slug').fill(slug);
	await page.getByTestId('posture-create').click();
	await expect(page).toHaveURL(/\/admin\/posture\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-label-de').fill('Hosting');
	await page.getByTestId('translation-statement-de').fill('Nur Deutschland. Keine Übermittlung.');
	// A tab names its language in that language, not by its code.
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('translation-label-en').fill('Hosting');
	await page.getByTestId('translation-statement-en').fill('Germany only. No transfer.');
	await submitAndWait(page, 'translation-save', '?/saveTranslations');

	await page.getByTestId('posture-status').selectOption('current');
	await page.getByTestId('posture-link-kind').selectOption('section');
	await page.getByTestId('posture-link-section').selectOption('faq');
	await page.getByTestId('posture-published').check();
	await submitAndWait(page, 'posture-save-meta', '?/saveMeta');

	// An address `URL` parses but the database's `LIKE 'https://%'` refuses is a
	// message beside the field, not a 500; the saved section link is untouched.
	await page.getByTestId('posture-link-kind').selectOption('url');
	await page.getByTestId('posture-link-url').fill('HTTPS://example.com');
	await submitAndWait(page, 'posture-save-meta', '?/saveMeta');
	await expect(
		page.getByText('Geben Sie eine Webadresse ein, die mit https:// beginnt.')
	).toBeVisible();
	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('posture-link-section')).toHaveValue('faq');

	// The list shows the label, the status and where the link points.
	await gotoAdmin(page, '/de/admin/posture');
	const row = page.getByRole('row').filter({ hasText: slug });
	await expect(row).toContainText('Hosting');
	await expect(row).toContainText('Aktuell');
	await expect(row).toContainText('Ein Bereich des Portals: Fragen');

	// A sentence naming the statement, not a subject type over a raw id.
	await gotoAdmin(page, '/de/admin/audit?action=posture.published');
	await expect(
		page.getByTestId(/^audit-subject-/).filter({ hasText: `die Aussage „${slug}“` })
	).toBeVisible();

	await gotoAdmin(page, '/de/admin/posture');
	await row.getByRole('link', { name: 'Hosting' }).click();
	page.once('dialog', (dialog) => dialog.accept());
	await page.getByTestId('posture-delete').click();
	await expect(page).toHaveURL(/\/admin\/posture$/);
	await expect(page.getByRole('row').filter({ hasText: slug })).toHaveCount(0);
});
