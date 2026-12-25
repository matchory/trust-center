import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, requester } from '../../src/lib/server/db/schema';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

test('an operator purges a requester and the record shows it', async ({ page }) => {
	const email = `purge-${randomUUID()}@erasure.example`;
	const person = await upsertRequester(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		locale: 'de'
	});

	await recordEvent(db, {
		action: 'document.downloaded',
		actor: { type: 'requester', id: person.id },
		subjectType: 'document_file',
		subjectId: randomUUID(),
		ip: '203.0.113.5',
		ua: 'Mozilla/5.0'
	});

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requesters');
	await expect(page.getByTestId(`requester-state-${person.id}`)).toHaveText('Aktiv');

	await gotoAdmin(page, `/de/admin/requesters/${person.id}`);
	await page.getByTestId('requester-purge').click();
	await expect(
		page.getByText('Jetzt löschen? Das lässt sich nicht rückgängig machen.')
	).toBeVisible();
	await page.getByTestId('requester-purge-confirm').click();

	await expect(page.getByTestId('requester-detail-state')).toHaveText('Gelöscht');
	await expect(page.locator('main')).not.toContainText('·');
	await expect(page.getByTestId('requester-purge')).toHaveCount(0);

	const [after] = await db.select().from(requester).where(eq(requester.id, person.id));
	expect(after!.purgedAt).not.toBeNull();
	expect(after!.email).not.toContain('erasure.example');

	expect(await db.select().from(auditEvent).where(eq(auditEvent.actorId, person.id))).toHaveLength(
		0
	);
	expect(await db.$count(auditEvent, eq(auditEvent.subjectId, person.id))).toBe(0);
	expect(await db.$count(auditEvent, eq(auditEvent.action, 'requester.purged'))).toBeGreaterThan(0);
});

test('the days on a requester’s page name the month in English', async ({ page }) => {
	const person = await upsertRequester(db, {
		email: `days-${randomUUID()}@days.example`,
		name: 'E2E Person',
		company: 'Acme',
		locale: 'en'
	});
	await db
		.update(requester)
		.set({ firstSeenAt: new Date('2026-04-03T12:00:00Z') })
		.where(eq(requester.id, person.id));

	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, `/en/admin/requesters/${person.id}`);
		await expect(page.locator('main')).toContainText('Apr 3, 2026');
	} finally {
		await db.delete(requester).where(eq(requester.id, person.id));
	}
});
