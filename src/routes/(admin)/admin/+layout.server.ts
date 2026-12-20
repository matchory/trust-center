import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
import { cachedOpenRequestCount } from '#lib/server/access/requests.ts';
import { auditSinkBacklog } from '#lib/server/auditsink/status.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { surfaceOpen } from '#lib/server/http/agent-surface.ts';
import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, setHeaders, parent, url }) => {
	// To the login rather than the portal: the public footer no longer links the
	// console (spec §6.1), so `/admin` is how staff get in. It reveals nothing
	// the footer did not advertise to every visitor before. With the page asked
	// for as the return path, so an agent's consent page survives the sign-in
	// (operations spec §Identity and OAuth); the login keeps only console paths.
	if (!locals.staff) {
		redirect(303, `/auth/sso/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
	}
	// On the response as well as in the head, so it covers the group's
	// non-HTML responses too.
	setHeaders({ 'x-robots-tag': 'noindex, nofollow' });
	const { locales, defaultLocale } = getConfig();
	// A contributor is shown neither, and is not sent them either: the nav
	// hiding a badge would still leave the number in the page data.
	const contributor = locals.staff.role === 'contributor';

	return {
		staff: locals.staff,
		locale: locals.locale,
		// "System" is stored as no cookie at all, so null resolves to it here
		// rather than being a third state the control has to render.
		theme: locals.theme ?? 'system',
		locales,
		defaultLocale,
		// No `SMTP_URL`: invitations, decisions and sign-in links are queued and
		// never sent, which the pages that promise them have to say.
		mailOff: !getConfig().mail.smtpUrl,
		// Off, the agents page answers 404, so the nav does not offer it.
		agentsEnabled: surfaceOpen('either', getConfig()),
		// One indexed query, and none at all while the sink is off — which is the
		// default. A stuck sink must be visible to an operator who never opens
		// the integrations page (audit sink spec §9, §10).
		//
		// The query is memoised per replica for a minute, so this is no longer
		// one query per admin page render (B1 §4.2); `BACKLOG_CACHE_MS` records
		// why a minute of staleness cannot mislead on a six-hour threshold.
		auditSinkBacklog: contributor ? null : await auditSinkBacklog(getDb()),
		// One indexed count, beside the sink's, and memoised on the same window
		// for the same reason (B1 §4.2). Admins and approvers see it: an approver
		// working the queue is exactly who the badge is for.
		openRequests: contributor ? null : await cachedOpenRequestCount(getDb()),
		// Against the stored default, not the sidebar's translated title: the two
		// read "Trust Center" today only by coincidence. Same test as the portal
		// home's `hasOrganizationName`. `parent()` reuses the root's branding
		// rather than querying it again.
		hasOrganizationName: (await parent()).branding.organizationName !== DEFAULT_ORGANIZATION_NAME
		// Branding is deliberately *not* returned here: the root layout's load
		// already queries it, and layout data is merged into this one's, so the
		// sidebar reads `data.branding` from there. Returning it again cost a
		// second `getBranding` query on every admin page load.
		//
		// What the sidebar takes from it is the logo and the name only.
		// `/branding.css` is not loaded in the admin area at all: --tc-primary is
		// any six-digit hex an operator can set, including values that fail
		// contrast as a 2px focus ring or as button text. The portal is where an
		// operator's brand belongs (spec §2.4).
	};
};
