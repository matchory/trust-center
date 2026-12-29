import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
import { cachedOpenRequestCount } from '#lib/server/access/queue.ts';
import { activityIdsFit } from '#lib/server/audit/stream.ts';
import { auditSinkBacklog } from '#lib/server/auditsink/status.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { decidingChannels } from '#lib/server/egress/endpoints.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { surfaceOpen } from '#lib/server/http/agent-surface.ts';
import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, setHeaders, parent, url }) => {
	if (!locals.staff) {
		redirect(303, `/auth/sso/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
	}
	setHeaders({ 'x-robots-tag': 'noindex, nofollow' });
	const { locales, defaultLocale } = getConfig();
	// The nav hiding a badge would still leave the number in the page data.
	const contributor = locals.staff.role === 'contributor';

	return {
		staff: locals.staff,
		locale: locals.locale,
		theme: locals.theme ?? 'system',
		locales,
		defaultLocale,
		mailOff: !getConfig().mail.smtpUrl,
		chatDecisions: getConfig().egress.enabled && decidingChannels().length > 0,
		agentsEnabled: surfaceOpen('either', getConfig()),
		auditSinkBacklog: contributor ? null : await auditSinkBacklog(getDb()),
		eventsStopped: !contributor && !(await activityIdsFit(getDb())),
		openRequests: contributor ? null : await cachedOpenRequestCount(getDb()),
		hasOrganizationName: (await parent()).branding.organizationName !== DEFAULT_ORGANIZATION_NAME
	};
};
