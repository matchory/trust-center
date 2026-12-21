import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mayDownload } from '../../src/lib/server/access/grants';
import { submitRequest } from '../../src/lib/server/access/submit';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessRequest,
	accessRule,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { seedAgreement, seedDocument, seedRule } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

/**
 * An auto-approve rule names the tiers a pattern match may hand out. A request
 * that *names* a document above those tiers must not come away holding it:
 * the person naming it is the unvetted requester, not staff.
 */

const LOCALES = ['de', 'en'];
const suffix = randomUUID().slice(0, 8);
const DOMAIN = `named-${suffix}.example`;

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let previousDefault: string | null;
let ruleId: string;
let ndaDocumentId: string;
let templateId: string;
let versionId: string;
let sha256: string;
const requesterIds: string[] = [];

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

	previousDefault = await defaultTemplateSetting.get(db);
	({ templateId, versionId, sha256 } = await seedAgreement(db, {
		slug: `named-nda-${suffix}`,
		locales: LOCALES
	}));
	await defaultTemplateSetting.set(db, templateId);

	ndaDocumentId = await seedDocument(db, { slug: `named-nda-doc-${suffix}`, tier: 'nda' });
	ruleId = await seedRule(db, { pattern: DOMAIN, priority: 5, tiers: ['request'] });
});

afterAll(async () => {
	await cleanUpMail();
	if (requesterIds.length > 0) {
		await db.delete(accessGrant).where(inArray(accessGrant.requesterId, requesterIds));
		await db.delete(accessRequest).where(inArray(accessRequest.requesterId, requesterIds));
		await db.delete(requester).where(inArray(requester.id, requesterIds));
	}
	await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	await defaultTemplateSetting.set(db, previousDefault);
	await db.delete(ndaAcceptance).where(eq(ndaAcceptance.versionId, versionId));
	await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, templateId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
	const [doc] = await db
		.delete(document)
		.where(eq(document.id, ndaDocumentId))
		.returning({ categoryId: document.categoryId });
	if (doc) await db.delete(documentCategory).where(eq(documentCategory.id, doc.categoryId));
	await close();
});

it('a request-tier auto-approval does not hand out an nda-tier document the request named', async () => {
	const { magicLinkToken } = await submitRequest(db, {
		email: `person-${randomUUID()}@${DOMAIN}`,
		name: 'A Person',
		company: 'Acme',
		justification: null,
		documentIds: [ndaDocumentId],
		tiers: [],
		locale: 'en',
		origin: {}
	});

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'en'
	});
	if (!outcome.ok) throw new Error('verification failed');
	requesterIds.push(outcome.requesterId);

	// Either fix is acceptable: the named document is left out of the grant, or
	// the request goes to a person. What must not exist is a rule-minted grant
	// that covers it.
	const covering = await db
		.select({ grantId: accessGrantDocument.grantId })
		.from(accessGrantDocument)
		.innerJoin(accessGrant, eq(accessGrant.id, accessGrantDocument.grantId))
		.where(
			and(
				eq(accessGrant.requesterId, outcome.requesterId),
				eq(accessGrantDocument.documentId, ndaDocumentId)
			)
		);
	expect.soft(covering).toEqual([]);

	// And the agreement step cannot finish the job: whatever the acceptance
	// route allows, accepting the default agreement must not open the document.
	try {
		await recordAcceptance(db, {
			requesterId: outcome.requesterId,
			versionId,
			typedName: 'A Person',
			sha256,
			ip: null,
			ua: null,
			locales: LOCALES
		});
	} catch {
		// A refusal of an acceptance nobody required is the stricter outcome.
	}
	expect(await mayDownload(db, outcome.requesterId, ndaDocumentId, { locales: LOCALES })).toBe(
		false
	);
});
