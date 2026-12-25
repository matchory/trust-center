import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicCertifications } from '#lib/server/content/certifications.ts';
import { listPublicControlGroups } from '#lib/server/content/controls.ts';
import { homeDocuments, listPortalDocuments } from '#lib/server/content/documents.ts';
import { portalLastUpdated } from '#lib/server/content/last-updated.ts';
import { listPublicPostureStatements } from '#lib/server/content/posture.ts';
import { listPublicUpdates } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { BUNDLE_MAX_BYTES, publicPackFiles } from '#lib/server/delivery/bundle.ts';
import { firstSentence } from '#lib/markdown/plain.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { PageServerLoad } from './$types';

const HOME_UPDATES = 3;

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	const db = getDb();
	const opts = { locale: locals.locale, defaultLocale: getConfig().defaultLocale };

	// Cached publicly, so nothing here may depend on the visitor.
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
		portalLastUpdated(db, { locales: getConfig().locales }),
		parent()
	]);

	const documents = categories.flatMap((category) => category.documents);
	const home = await homeDocuments(db, categories);
	const packFiles = publicPackFiles(categories);
	const packBytes = packFiles.reduce((sum, file) => sum + file.sizeBytes, 0);

	const controlGroups = groups.map((group) => ({
		id: group.id,
		slug: group.slug,
		name: group.name,
		nameLocale: group.nameLocale,
		isNameFallback: group.isNameFallback,
		description: group.description,
		inPlace: group.inPlace,
		shown: group.controls.length
	}));

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	return {
		certifications,
		posture: posture.map((item) =>
			item.link?.kind === 'section' && !sections.includes(item.link.section)
				? { ...item, link: null }
				: item
		),
		documents: home,
		documentCount: documents.length,
		publicPack: packFiles.length > 0 && packBytes <= BUNDLE_MAX_BYTES,
		controlGroups,
		updates: updates.map(({ body, ...update }) => ({
			...update,
			excerpt: firstSentence(body, update.translationLocale)
		})),
		lastUpdated,
		hasOrganizationName: branding.organizationName !== DEFAULT_ORGANIZATION_NAME
	};
};
