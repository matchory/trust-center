import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { PortalShell } from '#lib/portal/shell.ts';
import { offeredTopics } from '#lib/portal/update-kinds.ts';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { hasPublicCertification } from './certifications';
import { hasGatedDocuments } from './documents';
import { presentSections } from './presence';

export async function portalShell(locale: string): Promise<PortalShell> {
	const db = getDb();
	const locales = { locale, defaultLocale: getConfig().defaultLocale };
	const [present, gated, hasCertification] = await Promise.all([
		presentSections(db, locales),
		hasGatedDocuments(db),
		hasPublicCertification(db, locales)
	]);
	const sections = PORTAL_SECTIONS.map((section) => section.key).filter((key) => present.has(key));
	return {
		sections,
		topics: offeredTopics(sections, hasCertification),
		hasGatedDocuments: gated,
		mailOff: !getConfig().mail.smtpUrl
	};
}
