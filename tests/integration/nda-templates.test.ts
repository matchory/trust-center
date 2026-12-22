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

const createdTemplateIds: string[] = [];

async function createTemplate(target: Db, input: { slug: string }): Promise<string> {
	const id = await createTemplateRow(target, { slug: `${input.slug}-${randomUUID()}` });
	createdTemplateIds.push(id);
	return id;
}

// Versions first: they reference their template under RESTRICT.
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

	it('refuses to edit a body once the version is published', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await publishVersion(db, versionId, ['de']);

		for (const locale of LOCALES) {
			await expect(setVersionBody(db, versionId, locale, '# Anders')).rejects.toBeInstanceOf(
				VersionImmutable
			);
		}
	});

	it('refuses a body that waited for the publish to commit', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');

		let late!: Promise<unknown>;
		await db.transaction(async (tx) => {
			await publishVersion(tx, versionId, ['de']);
			late = setVersionBody(db, versionId, 'de', '# Anders').catch((cause: unknown) => cause);
			await new Promise((resolve) => setTimeout(resolve, 300));
		});

		expect(await late).toBeInstanceOf(VersionImmutable);
		expect((await effectiveVersion(db, templateId, ['de']))?.bodies.de?.bodyMd).toBe('# Vertrag');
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

		expect((await effectiveVersion(db, templateId, LOCALES))?.versionId).toBe(one.versionId);
	});

	it('has no effective version while every version is a draft', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		await setTemplateTranslation(db, templateId, 'en', { name: 'Mutual NDA', description: null });
		await createVersion(db, templateId);

		expect(await effectiveVersion(db, templateId, LOCALES)).toBeNull();
	});

	it('reports which locale blocks an otherwise-published version', async () => {
		const templateId = await createTemplate(db, { slug: 'mutual' });
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', '# Vertrag');
		await setVersionBody(db, versionId, 'en', '# Agreement');
		await publishVersion(db, versionId, LOCALES);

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

		expect(await effectiveVersion(db, templateId, ['de', 'en', 'fr'])).toBeNull();
	});

	it('reads the bodies of the version completeness chose, not of the newest candidate', async () => {
		const withFrench = ['de', 'en', 'fr'];
		const templateId = await createTemplate(db, { slug: 'mutual' });

		const one = await createVersion(db, templateId);
		await setVersionBody(db, one.versionId, 'de', '# Eins');
		await setVersionBody(db, one.versionId, 'en', '# One');
		await setVersionBody(db, one.versionId, 'fr', '# Un');
		await publishVersion(db, one.versionId, withFrench);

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
