import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedGrantRequiringAgreement, SeededRows, seedStaff } from '../setup/fixtures';

/**
 * `?/retire` on the version page: the operator's half of §4's first drift
 * (NDA-VERSION-RETIRE-UNREACHABLE). Before it, every blocked-grant test wrote
 * `nda_template_version.retired_at` directly, because nothing else did.
 */
const LOCALES = ['de', 'en'];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: LOCALES.join(','),
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'version-retire-'))
	});
});

const seeded = new SeededRows();
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const templates = await import('../../src/lib/server/nda/templates');
	const { blockedGrants } = await import('../../src/lib/server/access/blocked');
	return { db: getDb(), schema, templates, blockedGrants };
}

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	// Agreements are an admin's (red-team F-03); `seedStaff` makes an approver.
	await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, staffId));
});

afterAll(async () => {
	const { db, schema } = await modules();
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function retire(templateId: string, versionId: string): Promise<unknown> {
	const { actions } =
		await import('../../src/routes/(admin)/admin/agreements/[id=uuid]/versions/[versionId=uuid]/+page.server');
	const event = {
		...fakeRequestEvent({
			params: { id: templateId, versionId },
			locals: { staff: { id: staffId } } as never
		}),
		// The button's form, which posts nothing but itself.
		request: new Request('https://trust.example.com/', { method: 'POST', body: new FormData() })
	};
	try {
		return await (actions.retire as (event: unknown) => Promise<unknown>)(event);
	} catch (cause) {
		return cause;
	}
}

async function versionOf(templateId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select()
		.from(schema.ndaTemplateVersion)
		.where(eq(schema.ndaTemplateVersion.templateId, templateId));
	return row!;
}

async function retiredEvents(versionId: string) {
	const { db, schema } = await modules();
	return db
		.select({ meta: schema.auditEvent.meta, actorId: schema.auditEvent.actorId })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.action, 'nda_template_version.retired'),
				eq(schema.auditEvent.subjectId, versionId)
			)
		);
}

it('retires the version, records it, and the grant requiring it reads as blocked', async () => {
	const { db, blockedGrants } = await modules();
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: LOCALES
	});
	const version = await versionOf(templateId);

	expect((await blockedGrants(db, LOCALES)).has(grantId)).toBe(false);

	expect(await retire(templateId, version.id)).toEqual({ saved: true });

	expect((await versionOf(templateId)).retiredAt).toBeInstanceOf(Date);
	expect(await retiredEvents(version.id)).toEqual([{ meta: { version: 1 }, actorId: staffId }]);
	expect((await blockedGrants(db, LOCALES)).has(grantId)).toBe(true);
});

it('records nothing when the version is already retired', async () => {
	// A double submit, or a form from a stale tab. The log is append-only, so an
	// event for a retirement that changed nothing could never be taken back.
	const { db } = await modules();
	const { templateId } = await seedGrantRequiringAgreement(db, seeded, { locales: LOCALES });
	const version = await versionOf(templateId);

	await retire(templateId, version.id);
	expect(await retire(templateId, version.id)).toEqual({ saved: true });

	expect(await retiredEvents(version.id)).toHaveLength(1);
});

it('falls back to the version published before it, so the grant is not blocked', async () => {
	// What the page's sentence promises: another version still in force and
	// complete in every language takes the retired one's place.
	const { db, templates, blockedGrants } = await modules();
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: LOCALES
	});
	const first = await versionOf(templateId);

	const { versionId: second } = await templates.createVersion(db, templateId);
	for (const locale of LOCALES) {
		await templates.setVersionBody(db, second, locale, '# Second\n\nBody.');
	}
	await templates.publishVersion(db, second, LOCALES);

	expect(await retire(templateId, second)).toEqual({ saved: true });

	expect((await templates.effectiveVersion(db, templateId, LOCALES))?.versionId).toBe(first.id);
	expect((await blockedGrants(db, LOCALES)).has(grantId)).toBe(false);
});

it('refuses a draft, and writes nothing', async () => {
	// Retired before it was published, a draft could still be published later
	// and then never be in force — a state with no way out.
	const { db, templates } = await modules();
	const { templateId } = await seedGrantRequiringAgreement(db, seeded, { locales: LOCALES });
	const { versionId: draft } = await templates.createVersion(db, templateId);

	expect(await retire(templateId, draft)).toMatchObject({
		status: 409,
		data: { field: 'retire', message: 'not-published' }
	});
	expect(await retiredEvents(draft)).toEqual([]);
});

it('answers 404 for a version of another agreement', async () => {
	const { db } = await modules();
	const { templateId: mine } = await seedGrantRequiringAgreement(db, seeded, { locales: LOCALES });
	const { templateId: theirs } = await seedGrantRequiringAgreement(db, seeded, {
		locales: LOCALES
	});
	const version = await versionOf(theirs);

	expect(await retire(mine, version.id)).toMatchObject({ status: 404 });
	expect((await versionOf(theirs)).retiredAt).toBeNull();
});
