import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decideRequest } from '../../src/lib/server/access/decide';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRequest,
	document,
	documentCategory,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { seedDocument, seedRequest, seedRequester, seedStaff } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

/**
 * An nda-tier document cannot be granted while no default agreement is
 * configured. The approval form proposes the requirements, but the decision
 * is what writes the grant, so the decision has to refuse — not trust that
 * the form carried a requirement.
 */

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let previousDefault: string | null;
let staffId: string;
let requesterId: string;
let documentId: string;

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

	previousDefault = await defaultTemplateSetting.get(db);
	await defaultTemplateSetting.set(db, null);

	staffId = await seedStaff(db);
	requesterId = await seedRequester(db);
	documentId = await seedDocument(db, {
		slug: `nda-no-default-${randomUUID().slice(0, 8)}`,
		tier: 'nda'
	});
});

afterAll(async () => {
	await cleanUpMail();
	await db.delete(accessGrant).where(eq(accessGrant.requesterId, requesterId));
	await db.delete(accessRequest).where(eq(accessRequest.requesterId, requesterId));
	await db.delete(requester).where(eq(requester.id, requesterId));
	const [doc] = await db
		.delete(document)
		.where(eq(document.id, documentId))
		.returning({ categoryId: document.categoryId });
	if (doc) await db.delete(documentCategory).where(eq(documentCategory.id, doc.categoryId));
	await db.delete(staffUser).where(eq(staffUser.id, staffId));
	await defaultTemplateSetting.set(db, previousDefault);
	await close();
});

it('refuses an nda-tier approval while no default agreement is configured, even when the form names no requirement', async () => {
	const requestId = await seedRequest(db, { requesterId });

	await expect(
		decideRequest(db, {
			requestId,
			staff: { id: staffId },
			origin: {},
			decision: 'approve',
			documentIds: [documentId],
			tiers: ['nda'],
			groupIds: [],
			termDays: 30,
			reason: null,
			// What a stale form, or one posted without its requirement fields, carries.
			requirements: []
		})
	).rejects.toThrow();

	expect(
		await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
	).toHaveLength(0);
});
