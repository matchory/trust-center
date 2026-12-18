import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { recordAcceptance, validAcceptance } from '../../src/lib/server/nda/acceptance';
import { seedAgreement, seedRequester } from '../setup/fixtures';

/**
 * Per-company acceptance widens coverage to colleagues only at a domain an
 * unconditional rule matches. Everywhere else each person must accept — and a
 * person who did accept is covered by their own signature, whichever scope the
 * operator chose.
 */

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let templateId: string;
let versionId: string;
let sha256: string;
let requesterId: string;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	({ templateId, versionId, sha256 } = await seedAgreement(db, {
		slug: `own-${randomUUID().slice(0, 8)}`,
		locales: LOCALES
	}));
});

afterAll(async () => {
	await db.delete(ndaAcceptance).where(eq(ndaAcceptance.versionId, versionId));
	if (requesterId) await db.delete(requester).where(eq(requester.id, requesterId));
	await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, templateId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
	await close();
});

it('under domain scope, a person at a domain no rule matches is covered by their own acceptance', async () => {
	// No access rule names this domain: a staff-approved requester's company.
	const domain = `unruled-${randomUUID().slice(0, 8)}.example`;
	requesterId = await seedRequester(db, { email: `signatory@${domain}` });

	await recordAcceptance(db, {
		requesterId,
		versionId,
		typedName: 'A Signatory',
		sha256,
		ip: null,
		ua: null,
		locales: LOCALES
	});

	// The control: under person scope the acceptance covers them.
	expect(
		await validAcceptance(db, {
			requesterId,
			companyDomain: domain,
			templateId,
			scope: 'person',
			locales: LOCALES
		})
	).not.toBeNull();

	// Switching to per-company acceptance must not take that away.
	expect(
		await validAcceptance(db, {
			requesterId,
			companyDomain: domain,
			templateId,
			scope: 'domain',
			locales: LOCALES
		})
	).not.toBeNull();
});
