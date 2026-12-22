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
	const { grantId } = await seedGrantRequiringAgreement(db, seeded, { locales: ['en'] });

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	const blocked = await blockedGrants(db, ['en', 'de']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.locales).toContain('de');
});

it('stops reporting a grant once it is revoked', async () => {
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
