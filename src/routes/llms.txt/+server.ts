import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPublicAnswers } from '#lib/server/content/answers.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { listPublicCertifications } from '#lib/server/content/certifications.ts';
import { listPublicControlGroups } from '#lib/server/content/controls.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { portalLastUpdated } from '#lib/server/content/last-updated.ts';
import { renderLlmsTxt } from '#lib/server/content/llms-txt.ts';
import { portalShell } from '#lib/server/content/portal-shell.ts';
import { listPublicPostureStatements } from '#lib/server/content/posture.ts';
import { listPublicSubprocessors } from '#lib/server/content/subprocessors.ts';
import { listPublicUpdates } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

const UPDATES = 10;

export const GET: RequestHandler = async ({ locals, setHeaders }) => {
	const db = getDb();
	const { baseUrl, locales, defaultLocale } = getConfig();
	const { locale } = locals;
	const opts = { locale, defaultLocale };

	const [
		branding,
		shell,
		lastUpdated,
		certifications,
		posture,
		documents,
		controls,
		subprocessors,
		answers,
		updates
	] = await Promise.all([
		getBranding(db),
		portalShell(locale),
		portalLastUpdated(db, { locales }),
		listPublicCertifications(db, opts),
		listPublicPostureStatements(db, opts),
		listPortalDocuments(db, opts),
		listPublicControlGroups(db, opts),
		listPublicSubprocessors(db, opts),
		listPublicAnswers(db, opts),
		listPublicUpdates(db, { ...opts, limit: UPDATES })
	]);

	const body = renderLlmsTxt({
		baseUrl,
		locale,
		locales,
		branding,
		shell,
		lastUpdated,
		certifications,
		posture,
		documents,
		controls,
		subprocessors,
		answers,
		updates
	});

	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
