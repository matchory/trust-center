import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { overviewSnapshot } from '../../src/lib/server/admin/overview';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	auditEvent,
	documentCategory,
	documentTranslation,
	ndaTemplateVersion,
	oauthClient,
	oauthGrant,
	pendingAction,
	staffUser
} from '../../src/lib/server/db/schema';
import {
	inDays,
	seedDocument,
	seedGrant,
	seedGrantRequiringAgreement,
	SeededRows,
	seedRequester,
	seedStaff
} from '../setup/fixtures';

/**
 * The snapshot calls `getConfig()` for the audit sink and for mail, and the
 * integration suite runs with no application environment — the same reason
 * `auditsink-status.test.ts` mocks it. The sink off, which is the default
 * deployment; mail configured, so the attention panel holds only what each
 * case seeds (the mail-off item is `tests/unit/attention.test.ts`'s).
 */
let mcpEnabled = true;
vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		auditSink: { enabled: false },
		mail: { smtpUrl: 'smtp://mail.test' },
		mcp: { enabled: mcpEnabled },
		api: { enabled: false }
	})
}));

let db: Db;
let close: () => Promise<void>;

const seeded = new SeededRows();
const agentRows = { staff: [] as string[], clients: [] as string[], grants: [] as string[] };
const LOCALES = ['en', 'de'];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	if (agentRows.grants.length > 0) {
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, agentRows.grants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, agentRows.grants));
	}
	if (agentRows.clients.length > 0) {
		await db.delete(oauthClient).where(inArray(oauthClient.id, agentRows.clients));
	}
	if (agentRows.staff.length > 0) {
		await db.delete(staffUser).where(inArray(staffUser.id, agentRows.staff));
	}
	await seeded.cleanUp(db);
	await close();
});

/** A live grant expiring `n` days from now, owned by a requester of its own. */
async function liveGrant(n: number): Promise<string> {
	const requesterId = await seedRequester(db, {
		email: `overview-${randomUUID()}@overview.example`
	});
	seeded.requesters.push(requesterId);

	const grantId = await seedGrant(db, { requesterId, expiresAt: inDays(n) });
	seeded.grants.push(grantId);

	return grantId;
}

/** A published document carrying a translation in each of `locales`. */
async function documentWithTranslations(locales: readonly string[]): Promise<string> {
	const slug = `overview-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'public' });
	seeded.documents.push(documentId);

	for (const locale of locales) {
		await db.insert(documentTranslation).values({ documentId, locale, title: `Title ${locale}` });
	}

	// `seedDocument` mints the category, so the cleanup has to name it too.
	const [category] = await db
		.select({ id: documentCategory.id })
		.from(documentCategory)
		.where(eq(documentCategory.slug, `cat-${slug}`));
	seeded.categories.push(category!.id);

	return documentId;
}

it('counts a grant that ended inside the window against the ones that started', async () => {
	// §8.1's sub-line is a *net* change, so a window that gained two grants and
	// lost one reads +1. Measured as a delta across this test's own rows: the
	// numbers are deployment-wide and the suite shares one database.
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await liveGrant(30);
	const revoked = await liveGrant(30);
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	const after = await overviewSnapshot(db, { locales: LOCALES });

	expect(after.tiles.activeGrants.count - before.tiles.activeGrants.count).toBe(1);
	// Two started, one ended: +1.
	expect(after.tiles.activeGrants.net30 - before.tiles.activeGrants.net30).toBe(1);
});

it('names the nearest two grants expiring inside the window', async () => {
	// The sub-line is "nearest two by name" (spec §8.1), ordered by expiry
	// rather than by creation — an operator reads it to know who to talk to
	// first.
	await liveGrant(1);
	await liveGrant(5);

	const { tiles } = await overviewSnapshot(db, { locales: LOCALES });

	expect(tiles.expiring.count).toBeGreaterThanOrEqual(2);
	expect(tiles.expiring.nearest.length).toBeLessThanOrEqual(2);
	const [first, second] = tiles.expiring.nearest;
	expect(first!.expiresAt.getTime()).toBeLessThanOrEqual(second!.expiresAt.getTime());
});

it('leaves an expired grant out of the live count', async () => {
	// A lapsed grant confers nothing — `grantedDocuments` filters on
	// `expires_at`, so there is no window in which one still works, and the
	// tile must not suggest otherwise.
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await liveGrant(-1);

	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.tiles.activeGrants.count).toBe(before.tiles.activeGrants.count);
});

it('surfaces a blocked grant in both the tile and the attention panel', async () => {
	// The two read one set — §4's `blockedGrants` — and this is the assertion
	// that says the snapshot wired them to the same one rather than to two
	// queries that could drift apart.
	const before = await overviewSnapshot(db, { locales: ['en'] });

	const slug = `overview-${randomUUID().slice(0, 8)}`;
	const { templateId } = await seedGrantRequiringAgreement(db, seeded, { locales: ['en'], slug });
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	const after = await overviewSnapshot(db, { locales: ['en'] });

	// At least this grant: a whole-tier grant another file holds covers the new
	// document too, and is then blocked by the same agreement.
	const mine = after.attention.filter(
		(item) => item.kind === 'blocked-grant' && item.slug === slug
	);
	expect(mine.length).toBeGreaterThan(0);
	expect(after.tiles.blocked.count - before.tiles.blocked.count).toBe(mine.length);
	expect(after.attention.filter((item) => item.kind === 'blocked-grant')).toHaveLength(
		after.tiles.blocked.count
	);
});

it('counts a record missing a translation in an enabled locale', async () => {
	// §8.3's completeness figure. One UNION ALL rather than seven queries, on
	// the page an operator hits most — and a delta, because the count is
	// deployment-wide and the suite shares one database.
	const before = await overviewSnapshot(db, { locales: LOCALES });

	// English only, so it is incomplete the moment German is enabled.
	await documentWithTranslations(['en']);

	const after = await overviewSnapshot(db, { locales: LOCALES });

	expect(after.portal.untranslated - before.portal.untranslated).toBe(1);
});

it('does not count a record translated into every enabled locale', async () => {
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await documentWithTranslations(['en', 'de']);

	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.portal.untranslated - before.portal.untranslated).toBe(0);
});

it('ignores a translation in a locale nobody enabled', async () => {
	// The count is against the *enabled* set: a leftover French body does not
	// make a German-and-English deployment complete.
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await documentWithTranslations(['en', 'fr']);

	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.portal.untranslated - before.portal.untranslated).toBe(1);
});

it('dates the portal from the newest content publish, whatever the type', async () => {
	// §8.3 asks for "the latest publish" and there is no portal-wide action:
	// `resolveMetaAction` composes `${type}.published` per content type, so the
	// read matches the suffix. Nothing else in the suite covered it.
	//
	// No cleanup, and none is possible: `audit_event` forbids DELETE by trigger
	// (drizzle/0003, 0004). So this asserts a *relation to now* rather than a
	// count, and it cannot disturb another file.
	const before = new Date();
	await db.insert(auditEvent).values({
		actorType: 'staff',
		action: 'certification.published',
		subjectType: 'certification',
		subjectId: randomUUID()
	});

	const { portal } = await overviewSnapshot(db, { locales: LOCALES });

	expect(portal.lastPublishedAt).not.toBeNull();
	expect(portal.lastPublishedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
});

it('ignores an action that merely ends in something else', async () => {
	// The suffix is `.published`, matched with a leading wildcard. An action
	// like `answer.updated` written after a publish must not become the date.
	//
	// Its own publish first: under `--sequence.shuffle.tests` this may run
	// before the case above, and comparing two nulls would pass without
	// asserting anything.
	await db.insert(auditEvent).values({
		actorType: 'staff',
		action: 'document.published',
		subjectType: 'document',
		subjectId: randomUUID()
	});
	const { portal: withPublish } = await overviewSnapshot(db, { locales: LOCALES });
	expect(withPublish.lastPublishedAt).not.toBeNull();

	await db.insert(auditEvent).values({
		actorType: 'staff',
		action: 'answer.updated',
		subjectType: 'answer',
		subjectId: randomUUID()
	});

	const { portal: after } = await overviewSnapshot(db, { locales: LOCALES });

	expect(after.lastPublishedAt?.getTime()).toBe(withPublish.lastPublishedAt?.getTime());
});

// The item links to `/admin/agents`, which is a 404 with MCP off; an action
// left pending from before it was turned off must not send anyone there.
it("lists an agent's pending action only while MCP is on", async () => {
	const staffId = await seedStaff(db);
	agentRows.staff.push(staffId);
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: oauthClient.id });
	agentRows.clients.push(client!.id);
	const [grant] = await db
		.insert(oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: oauthGrant.id });
	agentRows.grants.push(grant!.id);
	await db.insert(pendingAction).values({
		grantId: grant!.id,
		operation: 'documents.set_status',
		input: {},
		description: 'Publish the document overview',
		expiresAt: inDays(1)
	});
	const pendingItems = async () =>
		(await overviewSnapshot(db, { locales: LOCALES, staffId })).attention.filter(
			(item) => item.kind === 'agent-pending'
		);

	try {
		mcpEnabled = true;
		expect(await pendingItems()).toHaveLength(1);
		mcpEnabled = false;
		expect(await pendingItems()).toEqual([]);
	} finally {
		mcpEnabled = true;
	}
});
