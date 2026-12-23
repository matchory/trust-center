import { error } from '@sveltejs/kit';
import { parseInsightParams } from '#lib/insights.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import {
	insightsActivity,
	insightsArrivals,
	insightsCompanies,
	insightsDecisions,
	insightsDemand,
	insightsDownloads,
	insightsFunnel,
	insightsGrants,
	insightsHeadline
} from '#lib/server/ops/insights.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const { url, locals } = event;
	const db = getDb();
	const { query, compare } = parseInsightParams(url.searchParams);

	const [
		headline,
		activity,
		funnel,
		decisions,
		arrivals,
		grants,
		downloads,
		demand,
		companies,
		documents,
		labels
	] = await Promise.all([
		runConsoleOperation(event, insightsHeadline, { ...query, compare }),
		runConsoleOperation(event, insightsActivity, query),
		runConsoleOperation(event, insightsFunnel, { ...query, compare }),
		runConsoleOperation(event, insightsDecisions, query),
		runConsoleOperation(event, insightsArrivals, query),
		runConsoleOperation(event, insightsGrants, query),
		runConsoleOperation(event, insightsDownloads, query),
		runConsoleOperation(event, insightsDemand, query),
		runConsoleOperation(event, insightsCompanies, query),
		listDocumentsForAdmin(db),
		listLabels(db)
	]).catch((cause) => {
		// A timezone the runtime knows and Postgres does not.
		if (cause instanceof OpError && cause.code === 'invalid') error(400, 'Invalid range.');
		throw cause;
	});

	const { defaultLocale } = getConfig();
	return {
		query,
		compare,
		period: headline.period,
		headline,
		activity,
		funnel,
		decisions,
		arrivals: arrivals.grid,
		grants,
		downloads: downloads.documents,
		demand: demand.documents,
		companies: companies.companies,
		documents: documents.map((doc) => ({
			id: doc.id,
			title: doc.titles[locals.locale] ?? doc.titles[defaultLocale] ?? doc.slug
		})),
		labels: labels.map(({ key, name }) => ({ key, name })),
		auditLog: locals.staff!.role === 'admin'
	};
};
