import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, ndaTemplateVersion } from '../../src/lib/server/db/schema';
import { seedGrantRequiringAgreement, SeededRows } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

const seeded = new SeededRows();

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await close();
});

it('reports a grant whose only effective version was retired', async () => {
	// §4's first drift. The grant was mintable when it was minted —
	// `recordRequirements` refuses a decision whose required agreement has no
	// renderable version — and became blocked afterwards, which is the only way
	// a grant can be blocked at all.
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['en']
	});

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
	const { grantId } = await seedGrantRequiringAgreement(db, seeded, { locales: ['en'] });

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	const blocked = await blockedGrants(db, ['en', 'de']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.locales).toContain('de');
});

it('stops reporting a grant once it is revoked', async () => {
	// §4 reads a **live** grant. A revoked one confers nothing, so an agreement
	// it once required that has stopped rendering is not work anybody can do —
	// and the Overview's tile counts this same set, so counting it would
	// headline a problem that does not exist.
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['en']
	});
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(true);

	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);
});

it('stops reporting a grant whose acceptance deadline has passed', async () => {
	// The other half of "live". An inert grant past `acceptance_due_at` reads
	// `unaccepted` and the sweep closes it; the requester is not sitting on an
	// unavailable page any more, because there is no longer anything to accept.
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['en']
	});
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(true);

	await db
		.update(accessGrant)
		.set({ acceptanceDueAt: new Date(Date.now() - 60_000) })
		.where(eq(accessGrant.id, grantId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);
});
