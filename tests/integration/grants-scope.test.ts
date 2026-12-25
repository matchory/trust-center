import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	countItems,
	mayDownload,
	resolveAccess,
	resolveGrant
} from '../../src/lib/server/access/resolve';
import { createGrant } from '../../src/lib/server/access/grants';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGroup,
	document,
	documentCategory,
	requester
} from '../../src/lib/server/db/schema';

const LOCALES = ['de', 'en'];
import { BY, seedDocument, seedRequester } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';

let db: Db;
let close: () => Promise<void>;

const inNinetyDays = () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);

beforeAll(() => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// `access_grant_group.group_id` is RESTRICT: a grant left here fails another file's cleanup.
	await db.delete(accessGrant);
	await close();
});

describe('grant resolution over sets', () => {
	beforeEach(async () => {
		await db.delete(accessGrant);
		await db.delete(document);
		await db.delete(documentCategory);
		await db.delete(accessGroup);
		await db.delete(requester);
	});

	it('covers a document named explicitly', async () => {
		const requesterId = await seedRequester(db);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: [],
			groupIds: [],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		expect(await mayDownload(db, requesterId, documentId, { locales: LOCALES })).toBe(true);
	});

	it('covers a whole tier, including a document published later', async () => {
		const requesterId = await seedRequester(db);

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [],
			tiers: ['request'],
			groupIds: [],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		const documentId = await seedDocument(db, { slug: 'later', tier: 'request' });
		expect(await mayDownload(db, requesterId, documentId, { locales: LOCALES })).toBe(true);
	});

	it('covers a whole group, including a document added to it later', async () => {
		const requesterId = await seedRequester(db);
		const groupId = await createGroup(db, { slug: 'customer', position: 0 }, BY);

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [],
			tiers: [],
			groupIds: [groupId],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });
		expect(await mayDownload(db, requesterId, documentId, { locales: LOCALES })).toBe(false);

		await setDocumentGroups(db, documentId, [groupId]);
		expect(await mayDownload(db, requesterId, documentId, { locales: LOCALES })).toBe(true);
	});

	it('grants nothing from an empty scope', async () => {
		const requesterId = await seedRequester(db);
		await seedDocument(db, { slug: 'soc2', tier: 'request' });

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [],
			tiers: [],
			groupIds: [],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		expect((await resolveAccess(db, requesterId, { locales: LOCALES })).documents.open).toEqual([]);
	});

	it('does not open an nda document for a grant of the nda tier alone', async () => {
		const requesterId = await seedRequester(db);
		const documentId = await seedDocument(db, { slug: 'pentest', tier: 'nda' });

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: ['nda'],
			groupIds: [],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		expect(await mayDownload(db, requesterId, documentId, { locales: LOCALES })).toBe(false);
	});

	it('counts only live, unrevoked scope', async () => {
		const requesterId = await seedRequester(db);
		await seedDocument(db, { slug: 'soc2', tier: 'request' });

		const { grantId } = await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [],
			tiers: ['request'],
			groupIds: [],
			expiresAt: new Date(Date.now() - 1000),
			acceptanceDueAt: null,
			termDays: 90
		});

		expect(
			countItems(await resolveGrant(db, grantId, { locales: LOCALES })).open.documentCount
		).toBe(0);
	});

	it('deduplicates a document covered by two sources', async () => {
		const requesterId = await seedRequester(db);
		const groupId = await createGroup(db, { slug: 'customer', position: 0 }, BY);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });
		await setDocumentGroups(db, documentId, [groupId]);

		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [documentId],
			tiers: ['request'],
			groupIds: [groupId],
			expiresAt: inNinetyDays(),
			acceptanceDueAt: null,
			termDays: 90
		});

		const granted = (await resolveAccess(db, requesterId, { locales: LOCALES })).documents.open;
		expect(granted).toHaveLength(1);
	});
});
