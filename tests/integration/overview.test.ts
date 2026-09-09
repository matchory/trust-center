import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { attentionItems } from '../../src/lib/server/admin/attention';
import { overviewTiles, portalStatus } from '../../src/lib/server/admin/overview';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantNda,
	ndaTemplate,
	document,
	documentCategory,
	documentTranslation,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { seedAgreement, seedGrant, seedInertGrant, seedRequester } from '../setup/fixtures';

/**
 * The audit-sink check reads `getConfig()` and the integration suite runs with
 * no application environment — the same reason `auditsink-status.test.ts`
 * mocks it. Off, which is the default deployment: the check then returns
 * nothing and the ranking below is the two checks under test.
 */
vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({ auditSink: { enabled: false } })
}));

let db: Db;
let close: () => Promise<void>;

const grants: string[] = [];
const requesters: string[] = [];
const templates: string[] = [];
const documents: string[] = [];
const categories: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

// Children before parents: `access_grant_nda` references both a grant and a
// template, and `nda_template_version.template_id` is ON DELETE RESTRICT — a
// version left behind fails a later file's template cleanup, not this one's.
afterAll(async () => {
	if (grants.length > 0) {
		await db.delete(accessGrantNda).where(inArray(accessGrantNda.grantId, grants));
		await db.delete(accessGrant).where(inArray(accessGrant.id, grants));
	}
	if (templates.length > 0) {
		await db.delete(ndaTemplateVersion).where(inArray(ndaTemplateVersion.templateId, templates));
		await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, templates));
	}
	if (requesters.length > 0) {
		await db.delete(requester).where(inArray(requester.id, requesters));
	}
	if (documents.length > 0) {
		await db.delete(documentTranslation).where(inArray(documentTranslation.documentId, documents));
		await db.delete(document).where(inArray(document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}

	await close();
});

const days = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

/** A live grant expiring `n` days from now, owned by a requester of its own. */
async function liveGrant(n: number): Promise<string> {
	const requesterId = await seedRequester(db, {
		email: `overview-${randomUUID()}@overview.example`
	});
	requesters.push(requesterId);

	const grantId = await seedGrant(db, { requesterId, expiresAt: days(n) });
	grants.push(grantId);

	return grantId;
}

it('counts a grant that ended inside the window against the ones that started', async () => {
	// §8.1's sub-line is a *net* change, so a window that gained two grants and
	// lost one reads +1. Measured as a delta across this test's own rows: the
	// numbers are deployment-wide and the suite shares one database.
	const before = await overviewTiles(db, { locales: ['en'] });

	await liveGrant(30);
	const revoked = await liveGrant(30);
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	const after = await overviewTiles(db, { locales: ['en'] });

	expect(after.activeGrants.count - before.activeGrants.count).toBe(1);
	// Two started, one ended: +1.
	expect(after.activeGrants.net30 - before.activeGrants.net30).toBe(1);
});

it('names the nearest two grants expiring inside the window', async () => {
	// The sub-line is "nearest two by name" (spec §8.1), ordered by expiry
	// rather than by creation — an operator reads it to know who to talk to
	// first.
	await liveGrant(1);
	await liveGrant(5);

	const tiles = await overviewTiles(db, { locales: ['en'] });

	expect(tiles.expiring.count).toBeGreaterThanOrEqual(2);
	expect(tiles.expiring.nearest.length).toBeLessThanOrEqual(2);
	// Ascending by expiry, so the first named is the soonest to lapse.
	const [first, second] = tiles.expiring.nearest;
	expect(first!.expiresAt.getTime()).toBeLessThanOrEqual(second!.expiresAt.getTime());
});

it('leaves an expired grant out of the live count', async () => {
	// A lapsed grant confers nothing — `grantedDocuments` filters on
	// `expires_at`, so there is no window in which one still works, and the
	// tile must not suggest otherwise.
	const before = await overviewTiles(db, { locales: ['en'] });

	await liveGrant(-1);

	const after = await overviewTiles(db, { locales: ['en'] });
	expect(after.activeGrants.count).toBe(before.activeGrants.count);
});

/** A grant whose required agreement has stopped being renderable (spec §4). */
async function blockedGrant(): Promise<string> {
	const { templateId } = await seedAgreement(db, {
		slug: `attention-${randomUUID().slice(0, 8)}`,
		locales: ['en']
	});
	templates.push(templateId);

	const requesterId = await seedRequester(db, {
		email: `attention-${randomUUID()}@overview.example`
	});
	requesters.push(requesterId);

	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
	grants.push(grantId);

	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	return grantId;
}

it('ranks a blocked grant above an expiring one', async () => {
	// §8.2: the panel shows the top two by severity. A grant whose agreement
	// will not render is a person stuck on an unavailable page while the
	// acceptance clock runs; one expiring in six days is a diary note.
	await liveGrant(6);
	await blockedGrant();

	const items = await attentionItems(db, { locales: ['en'] });

	expect(items[0]?.severity).toBe('danger');
	expect(items[0]?.kind).toBe('blocked-grant');
	expect(items.some((item) => item.kind === 'expiring-grant')).toBe(true);
	// Every danger before every warning, not merely one at the front.
	const firstWarn = items.findIndex((item) => item.severity === 'warn');
	expect(items.slice(firstWarn).every((item) => item.severity === 'warn')).toBe(true);
});

it('says nothing at all when nothing is wrong', async () => {
	// A1's empty state is its own line — "nothing here means nothing is
	// blocked" — so an empty array is the page's cue, not a zero to render.
	// Asserted against a registry with no checks in it rather than against the
	// shared database, which always has rows.
	const items = await attentionItems(db, { locales: ['en'], checks: [] });

	expect(items).toEqual([]);
});

/** A published document carrying a translation in each of `locales`. */
async function documentWithTranslations(locales: readonly string[]): Promise<string> {
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `overview-${randomUUID().slice(0, 8)}` })
		.returning({ id: documentCategory.id });
	categories.push(category!.id);

	const [row] = await db
		.insert(document)
		.values({
			slug: `overview-${randomUUID().slice(0, 8)}`,
			categoryId: category!.id,
			tier: 'public',
			status: 'published'
		})
		.returning({ id: document.id });
	documents.push(row!.id);

	for (const locale of locales) {
		await db
			.insert(documentTranslation)
			.values({ documentId: row!.id, locale, title: `Title ${locale}` });
	}

	return row!.id;
}

it('counts a record missing a translation in an enabled locale', async () => {
	// §8.3's completeness figure. One UNION ALL rather than seven queries, on
	// the page an operator hits most — and a delta, because the count is
	// deployment-wide and the suite shares one database.
	const before = await portalStatus(db, ['en', 'de']);

	// English only, so it is incomplete the moment German is enabled.
	await documentWithTranslations(['en']);

	const after = await portalStatus(db, ['en', 'de']);

	expect(after.untranslated - before.untranslated).toBe(1);
});

it('does not count a record translated into every enabled locale', async () => {
	const before = await portalStatus(db, ['en', 'de']);

	await documentWithTranslations(['en', 'de']);

	expect((await portalStatus(db, ['en', 'de'])).untranslated - before.untranslated).toBe(0);
});

it('ignores a translation in a locale nobody enabled', async () => {
	// The count is against the *enabled* set: a leftover French body does not
	// make a German-and-English deployment complete.
	const before = await portalStatus(db, ['en', 'de']);

	await documentWithTranslations(['en', 'fr']);

	expect((await portalStatus(db, ['en', 'de'])).untranslated - before.untranslated).toBe(1);
});
