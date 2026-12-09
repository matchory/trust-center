import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import { MarkdownNotInSubset } from '../../src/lib/markdown/subset';
import { ndaTemplate, ndaTemplateVersion } from '../../src/lib/server/db/schema';
import {
	createTemplate as createTemplateRow,
	createVersion,
	effectiveVersion,
	listTemplates,
	publishVersion,
	setTemplateTranslation,
	setVersionBody,
	VersionImmutable,
	VersionIncomplete
} from '../../src/lib/server/nda/templates';
import type { Db } from '../../src/lib/server/db';

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

// Templates this file created, so cleanup deletes exactly those rows rather
// than every template in the suite's shared database. Every case takes a fresh
// slug (`slug` is UNIQUE), which is what lets the cases share one database
// without a sweep between them.
const createdTemplateIds: string[] = [];

async function createTemplate(target: Db, input: { slug: string }): Promise<string> {
	const id = await createTemplateRow(target, { slug: `${input.slug}-${randomUUID()}` });
	createdTemplateIds.push(id);
	return id;
}

// Everything referencing `nda_template`: `nda_template_translation` (CASCADE),
// `nda_template_version` (RESTRICT), `access_group.nda_template_id` and
// `access_grant_nda` (both RESTRICT). Referencing `nda_template_version`:
// `nda_template_body` (CASCADE) and `nda_acceptance` (RESTRICT). This file
// writes translations, versions and bodies only, so versions go first (taking
// their bodies with them), then the templates (taking their translations).
afterAll(async () => {
	if (createdTemplateIds.length) {
		await db
			.delete(ndaTemplateVersion)
			.where(inArray(ndaTemplateVersion.templateId, createdTemplateIds));
		await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, createdTemplateIds));
	}
	await close();
});

describe('nda templates', () => {
	it('numbers versions from one, per template', async () => {
		const a = await createTemplate(db, { slug: 'mutual' });
		const b = await createTemplate(db, { slug: 'reseller' });

		expect((await createVersion(db, a)).version).toBe(1);
		expect((await createVersion(db, a)).version).toBe(2);
		expect((await createVersion(db, b)).version).toBe(1);
	});

	it('refuses a second version row with the same (template, number)', async () => {
		// The row lock in `createVersion` is what actually serializes concurrent
		// callers; this constraint is the backstop for anything that bypasses it,
		// and the one thing an integration test can assert without a race.
		const templateId = await createTemplate(db, { slug: 'mutual' });
		await createVersion(db, templateId);

		await expect(
			db.insert(ndaTemplateVersion).values({ templateId, version: 1 })
		).rejects.toThrow();
	});

	it('refuses to publish a version with a locale missing', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');

		await expect(publishVersion(db, versionId, LOCALES)).rejects.toBeInstanceOf(VersionIncomplete);
	});

	it('publishes when every enabled locale has a body', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await setVersionBody(db, versionId, 'en', '# Agreement');

		await publishVersion(db, versionId, LOCALES);

		const effective = await effectiveVersion(db, templateId, LOCALES);
		expect(effective?.versionId).toBe(versionId);
		expect(effective?.bodies.en?.bodyMd).toBe('# Agreement');
	});

	it('refuses a body outside the subset', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);

		await expect(setVersionBody(db, versionId, 'de', '<script>x</script>')).rejects.toBeInstanceOf(
			MarkdownNotInSubset
		);
	});

	it('refuses to edit a body once the version has been accepted', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await db
			.update(ndaTemplateVersion)
			.set({ firstAcceptedAt: new Date() })
			.where(eq(ndaTemplateVersion.id, versionId));

		await expect(setVersionBody(db, versionId, 'de', '# Anders')).rejects.toBeInstanceOf(
			VersionImmutable
		);
	});

	it('records a stable hash of the exact stored bytes', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);

		const first = await setVersionBody(db, versionId, 'de', '# Vertrag');
		const again = await setVersionBody(db, versionId, 'de', '# Vertrag');
		const other = await setVersionBody(db, versionId, 'en', '# Agreement');

		expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(again.sha256).toBe(first.sha256);
		expect(other.sha256).not.toBe(first.sha256);
	});

	it('ignores a draft and a retired version when resolving the effective one', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });

		const one = await createVersion(db, templateId);
		await setVersionBody(db, one.versionId, 'de', '# Eins');
		await setVersionBody(db, one.versionId, 'en', '# One');
		await publishVersion(db, one.versionId, LOCALES);

		const two = await createVersion(db, templateId);
		await setVersionBody(db, two.versionId, 'de', '# Zwei');
		await setVersionBody(db, two.versionId, 'en', '# Two');
		await publishVersion(db, two.versionId, LOCALES);

		expect((await effectiveVersion(db, templateId, LOCALES))?.versionId).toBe(two.versionId);

		await db
			.update(ndaTemplateVersion)
			.set({ retiredAt: new Date() })
			.where(eq(ndaTemplateVersion.id, two.versionId));

		// Falls back to the newest still-effective version, not to nothing.
		expect((await effectiveVersion(db, templateId, LOCALES))?.versionId).toBe(one.versionId);
	});

	it('has no effective version while every version is a draft', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		await setTemplateTranslation(db, templateId, 'en', { name: 'Mutual NDA', description: null });
		await createVersion(db, templateId);

		expect(await effectiveVersion(db, templateId, LOCALES)).toBeNull();
	});

	it('reports which locale blocks an otherwise-published version', async () => {
		// §5.2's second control. Without this the admin list says "version 1
		// effective" while the click-through refuses to render it, and the only
		// place the mismatch surfaces is a requester's dead end.
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await setVersionBody(db, versionId, 'en', '# Agreement');
		await publishVersion(db, versionId, LOCALES);

		// Found by id: another file's templates may share the table.
		const row = (await listTemplates(db, ['de', 'en', 'fr'])).find(
			(entry) => entry.id === templateId
		);
		expect(row?.effectiveVersionNumber).toBeNull();
		expect(row?.blockedLocales).toEqual(['fr']);
	});

	it('re-checks locale completeness at read time, so adding a locale unpublishes nothing silently', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await setVersionBody(db, versionId, 'en', '# Agreement');
		await publishVersion(db, versionId, LOCALES);

		// A deployment that later enables `fr` has no French body for this
		// version. §5.2 requires the refusal to be visible rather than leaving a
		// requester on an "unavailable" page while their deadline ticks down.
		expect(await effectiveVersion(db, templateId, ['de', 'en', 'fr'])).toBeNull();
	});

	it('reads the bodies of the version completeness chose, not of the newest candidate', async () => {
		// `effectiveVersion` asks the completeness question on `(version_id,
		// locale)` and reads `body_md` afterwards for the winner alone — which is
		// what keeps a table scan's worth of contract text off the gated download
		// path. The split is equivalent only while that second read is keyed on
		// the *winner*: keyed on the newest candidate it returns version 2's text
		// under version 1's id, and `recordAcceptance` then refuses the exact body
		// the click-through rendered. Mutating the key proved nothing here caught
		// that — `nda-delivery.test.ts` reaches it only through
		// `recordAcceptance`, so the failure arrived as a rejected signature.
		const withFrench = ['de', 'en', 'fr'];
		const templateId = await createTemplate(db, { slug: 'mutual' });

		const one = await createVersion(db, templateId);
		await setVersionBody(db, one.versionId, 'de', '# Eins');
		await setVersionBody(db, one.versionId, 'en', '# One');
		await setVersionBody(db, one.versionId, 'fr', '# Un');
		await publishVersion(db, one.versionId, withFrench);

		// Newer, published, and complete in the two base locales — but never
		// French, so with `fr` enabled version 1 stays in force.
		const two = await createVersion(db, templateId);
		await setVersionBody(db, two.versionId, 'de', '# Zwei');
		await setVersionBody(db, two.versionId, 'en', '# Two');
		await publishVersion(db, two.versionId, LOCALES);

		const effective = await effectiveVersion(db, templateId, withFrench);

		expect(effective?.versionId).toBe(one.versionId);
		expect(effective?.version).toBe(1);
		expect(effective?.bodies.fr?.bodyMd).toBe('# Un');
		expect(effective?.bodies.de?.bodyMd).toBe('# Eins');
	});
});
