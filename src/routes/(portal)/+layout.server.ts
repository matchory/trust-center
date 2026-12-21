import { hasRequestableDocument } from '#lib/server/access/requests.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { presentSections } from '#lib/server/content/presence.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { LayoutServerLoad } from './$types';

// No `setHeaders` here, deliberately: this load runs for every portal page,
// the gated `/access` subtree included, and each page states its own
// cacheability. A header set here would either make the public pages
// uncacheable or collide with `/access`'s `no-store`. What it reads is public
// and the same for every visitor, so it changes neither answer.
export const load: LayoutServerLoad = async ({ locals }) => {
	const db = getDb();
	const [present, canRequest] = await Promise.all([
		presentSections(db, { locale: locals.locale, defaultLocale: getConfig().defaultLocale }),
		hasRequestableDocument(db)
	]);
	// An array in display order rather than the Set, so layout data serialises
	// and every consumer iterates in the same order.
	return {
		sections: PORTAL_SECTIONS.map((section) => section.key).filter((key) => present.has(key)),
		// No `SMTP_URL` is a supported deployment: mail is queued and never sent.
		// Every page that promises a link by email says so instead of promising.
		mailOff: !getConfig().mail.smtpUrl,
		// Whether a gated document is published. Public, like the sections, and
		// the same for every visitor.
		canRequest
	};
};
