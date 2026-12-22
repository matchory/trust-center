import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { PortalShell } from '#lib/portal/shell.ts';
import { offeredTopics } from '#lib/portal/update-kinds.ts';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { hasPublicCertification } from './certifications';
import { hasGatedDocuments } from './documents';
import { presentSections } from './presence';

/**
 * What the portal's header and footer are drawn from: the portal layout's
 * load, and the root layout's for an address no route matches, whose 404 the
 * portal layout never sees. All of it is public and the same for every visitor.
 */
export async function portalShell(locale: string): Promise<PortalShell> {
	const db = getDb();
	const [present, gated, hasCertification] = await Promise.all([
		presentSections(db, { locale, defaultLocale: getConfig().defaultLocale }),
		hasGatedDocuments(db),
		hasPublicCertification(db)
	]);
	// An array in display order rather than the Set, so layout data serialises
	// and every consumer iterates in the same order.
	const sections = PORTAL_SECTIONS.map((section) => section.key).filter((key) => present.has(key));
	return {
		sections,
		// The subscription topics worth offering; none, and nothing links the
		// subscribe page.
		topics: offeredTopics(sections, hasCertification),
		// With nothing gated published, "Your documents" can never hold anything
		// and a request could ask for nothing.
		hasGatedDocuments: gated,
		// No `SMTP_URL` is a supported deployment: mail is queued and never sent.
		// Every page that promises a link by email says so instead of promising.
		mailOff: !getConfig().mail.smtpUrl
	};
}
