import { isNotNull } from 'drizzle-orm';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaTemplateVersion } from '#lib/server/db/schema/index.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { PageServerLoad } from './$types';

/** The list's filter: every agreement, those with a version in force, or those without. */
const SEGMENTS = ['all', 'in-force', 'none'] as const;
type Segment = (typeof SEGMENTS)[number];

export const load: PageServerLoad = async ({ url }) => {
	const db = getDb();
	const [templates, published] = await Promise.all([
		listTemplates(db, getConfig().locales),
		// Which agreements were ever published, so one with nothing in force now
		// is told apart from one nobody has published yet (`agreementState`).
		db
			.selectDistinct({ templateId: ndaTemplateVersion.templateId })
			.from(ndaTemplateVersion)
			.where(isNotNull(ndaTemplateVersion.effectiveFrom))
	]);
	const everPublished = new Set(published.map((row) => row.templateId));
	const segment = url.searchParams.get('segment');
	return {
		segment: (SEGMENTS as readonly string[]).includes(segment ?? '') ? (segment as Segment) : 'all',
		templates: templates.map((template) => ({
			...template,
			everPublished: everPublished.has(template.id)
		}))
	};
};
