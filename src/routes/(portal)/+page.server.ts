import { getConfig } from '#lib/server/config/index.ts';
import { DEFAULT_ORGANIZATION_NAME } from '#lib/server/content/branding.ts';
import { listPublicCertifications } from '#lib/server/content/certifications.ts';
import { listPublicControlGroups } from '#lib/server/content/controls.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { portalLastUpdated } from '#lib/server/content/last-updated.ts';
import { listPublicPostureStatements } from '#lib/server/content/posture.ts';
import { listPublicUpdates } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { firstSentence } from '#lib/markdown/plain.ts';
import type { PageServerLoad } from './$types';

/** The register shows the start of the list; the documents page has the rest (spec §6.2). */
const HOME_DOCUMENTS = 5;
const HOME_UPDATES = 3;

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const db = getDb();
	const opts = { locale: locals.locale, defaultLocale: getConfig().defaultLocale };

	// Everything here is public and the same for every visitor in a locale, which
	// is what keeps the cache header below honest: no requester is read.
	const [
		certifications,
		posture,
		categories,
		groups,
		updates,
		lastUpdated,
		{ sections, branding }
	] = await Promise.all([
		listPublicCertifications(db, opts),
		listPublicPostureStatements(db, opts),
		listPortalDocuments(db, opts),
		listPublicControlGroups(db, opts),
		listPublicUpdates(db, { ...opts, limit: HOME_UPDATES }),
		portalLastUpdated(db),
		parent()
	]);

	const documents = categories.flatMap((category) => category.documents);

	// Counts only: the rows themselves are the controls page's to draw.
	const controlGroups = groups.map((group) => ({
		id: group.id,
		slug: group.slug,
		name: group.name,
		description: group.description,
		inPlace: group.inPlace,
		shown: group.controls.length
	}));

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
	return {
		certifications,
		// A section link is offered only where that section exists, so the panel
		// never points at a page that answers 404. The statement itself stays.
		posture: posture.map((item) =>
			item.link?.kind === 'section' && !sections.includes(item.link.section)
				? { ...item, link: null }
				: item
		),
		documents: documents.slice(0, HOME_DOCUMENTS),
		documentCount: documents.length,
		hasRestricted: documents.some((item) => item.tier !== 'public'),
		controlGroups,
		// The first sentence only: the whole body would ride along in the page
		// data for nothing.
		updates: updates.map(({ body, ...update }) => ({
			...update,
			excerpt: firstSentence(body, update.translationLocale)
		})),
		lastUpdated,
		// "How Trust Center protects your data" is not a sentence anyone would
		// write, so with no name of its own the title speaks as "we".
		hasOrganizationName: branding.organizationName !== DEFAULT_ORGANIZATION_NAME
	};
};
