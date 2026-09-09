import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantNda,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import { seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

const grants: string[] = [];
const requesters: string[] = [];
const templates: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

// Children before parents, and enumerate the referencing set before trusting
// this: `access_grant_nda` references both a grant and a template, and
// `nda_template_version.template_id` is ON DELETE RESTRICT — a version left
// behind makes a later file's template cleanup fail, not this one's.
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

	await close();
});

/** A live grant that requires one agreement, renderable in `locales` today. */
async function grantRequiringAgreement(
	locales: readonly string[]
): Promise<{ grantId: string; templateId: string }> {
	const { templateId } = await seedAgreement(db, {
		slug: `blocked-${randomUUID().slice(0, 8)}`,
		locales
	});
	templates.push(templateId);

	const requesterId = await seedRequester(db, {
		email: `blocked-${randomUUID()}@blocked.example`
	});
	requesters.push(requesterId);

	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
	grants.push(grantId);

	return { grantId, templateId };
}

it('reports a grant whose only effective version was retired', async () => {
	// §4's first drift. The grant was mintable when it was minted —
	// `recordRequirements` refuses a decision whose required agreement has no
	// renderable version — and became blocked afterwards, which is the only way
	// a grant can be blocked at all.
	const { grantId, templateId } = await grantRequiringAgreement(['en']);

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	const blocked = await blockedGrants(db, ['en']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.slug).toBeTruthy();
});

it('reports a grant whose agreement has no body in a newly enabled locale', async () => {
	// §4's second drift, and the one §11 says would otherwise only be found in
	// production: LOCALES gains a locale the effective version cannot render.
	// The locale set is an argument for exactly this reason — a value
	// snapshotted onto the grant could not see the drift being detected.
	const { grantId } = await grantRequiringAgreement(['en']);

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	const blocked = await blockedGrants(db, ['en', 'de']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.locales).toContain('de');
});
