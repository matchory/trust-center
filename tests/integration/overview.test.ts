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
	postureStatement,
	postureStatementTranslation,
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

async function liveGrant(n: number): Promise<string> {
	const requesterId = await seedRequester(db, {
		email: `overview-${randomUUID()}@overview.example`
	});
	seeded.requesters.push(requesterId);

	const grantId = await seedGrant(db, { requesterId, expiresAt: inDays(n) });
	seeded.grants.push(grantId);

	return grantId;
}

async function documentWithTranslations(locales: readonly string[]): Promise<string> {
	const slug = `overview-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'public' });
	seeded.documents.push(documentId);

	for (const locale of locales) {
		await db.insert(documentTranslation).values({ documentId, locale, title: `Title ${locale}` });
	}

	const [category] = await db
		.select({ id: documentCategory.id })
		.from(documentCategory)
		.where(eq(documentCategory.slug, `cat-${slug}`));
	seeded.categories.push(category!.id);

	return documentId;
}

it('counts a grant that ended inside the window against the ones that started', async () => {
	// Measured as a delta: the numbers are deployment-wide and the suite shares one database.
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await liveGrant(30);
	const revoked = await liveGrant(30);
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	const after = await overviewSnapshot(db, { locales: LOCALES });

	expect(after.tiles.activeGrants.count - before.tiles.activeGrants.count).toBe(1);
	expect(after.tiles.activeGrants.net30 - before.tiles.activeGrants.net30).toBe(1);
});

it('does not count a grant that waits on an agreement as started or ended', async () => {
	const before = await overviewSnapshot(db, { locales: LOCALES });

	const waiting = await liveGrant(30);
	const withdrawn = await liveGrant(30);
	const inert = { expiresAt: null, acceptanceDueAt: inDays(5) };
	await db.update(accessGrant).set(inert).where(eq(accessGrant.id, waiting));
	const onlyWaiting = await overviewSnapshot(db, { locales: LOCALES });
	expect(onlyWaiting.tiles.activeGrants.net30 - before.tiles.activeGrants.net30).toBe(1);

	await db
		.update(accessGrant)
		.set({ ...inert, revokedAt: new Date() })
		.where(eq(accessGrant.id, withdrawn));
	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.tiles.activeGrants).toEqual(before.tiles.activeGrants);
});

it('names the nearest two grants expiring inside the window', async () => {
	await liveGrant(1);
	await liveGrant(5);

	const { tiles } = await overviewSnapshot(db, { locales: LOCALES });

	expect(tiles.expiring.count).toBeGreaterThanOrEqual(2);
	expect(tiles.expiring.nearest.length).toBeLessThanOrEqual(2);
	const [first, second] = tiles.expiring.nearest;
	expect(first!.expiresAt.getTime()).toBeLessThanOrEqual(second!.expiresAt.getTime());
});

it('leaves an expired grant out of the live count', async () => {
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await liveGrant(-1);

	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.tiles.activeGrants.count).toBe(before.tiles.activeGrants.count);
});

it('surfaces a blocked grant in both the tile and the attention panel', async () => {
	const before = await overviewSnapshot(db, { locales: ['en'] });

	const slug = `overview-${randomUUID().slice(0, 8)}`;
	const { templateId } = await seedGrantRequiringAgreement(db, seeded, { locales: ['en'], slug });
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	const after = await overviewSnapshot(db, { locales: ['en'] });

	// At least this grant: another file's whole-tier grant may be blocked by it too.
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
	const before = await overviewSnapshot(db, { locales: LOCALES });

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

it('counts a posture statement missing a translation', async () => {
	const before = await overviewSnapshot(db, { locales: LOCALES });

	const [statement] = await db
		.insert(postureStatement)
		.values({ slug: `overview-${randomUUID().slice(0, 8)}` })
		.returning({ id: postureStatement.id });
	try {
		await db
			.insert(postureStatementTranslation)
			.values({ statementId: statement!.id, locale: 'en', label: 'Label', statement: 'Text' });

		const after = await overviewSnapshot(db, { locales: LOCALES });
		expect(after.portal.untranslated - before.portal.untranslated).toBe(1);
	} finally {
		await db.delete(postureStatement).where(eq(postureStatement.id, statement!.id));
	}
});

it('ignores a translation in a locale nobody enabled', async () => {
	const before = await overviewSnapshot(db, { locales: LOCALES });

	await documentWithTranslations(['en', 'fr']);

	const after = await overviewSnapshot(db, { locales: LOCALES });
	expect(after.portal.untranslated - before.portal.untranslated).toBe(1);
});

it('dates the portal from the newest content publish, whatever the type', async () => {
	// `audit_event` forbids DELETE, so this asserts a relation to now rather than a count.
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
	// Its own publish first: shuffled ahead of the case above, it would compare two nulls.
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
