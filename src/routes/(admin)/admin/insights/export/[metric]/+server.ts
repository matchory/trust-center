import { error, type RequestEvent } from '@sveltejs/kit';
import type { InsightQuery } from '#lib/insights.ts';
import { redirectForeignNavigation } from '#lib/server/admin/guard.ts';
import { insightParamsFrom } from '#lib/server/analytics/index.ts';
import { csvRow } from '#lib/server/csv.ts';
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
	insightsGrants
} from '#lib/server/ops/insights.ts';
import type { RequestHandler } from './$types';

type Cell = string | number | null;
type Sheet = { head: string[]; rows: Cell[][] };
type Event = Pick<RequestEvent, 'locals' | 'getClientAddress'>;

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const SHEETS: Record<string, (event: Event, query: InsightQuery) => Promise<Sheet>> = {
	requests: async (event, query) => {
		const { requests } = await runConsoleOperation(event, insightsActivity, query);
		return {
			head: ['start', 'approved', 'denied', 'open'],
			rows: requests.map((row) => [row.start, row.approved, row.denied, row.open])
		};
	},
	downloads: async (event, query) => {
		const { downloads } = await runConsoleOperation(event, insightsActivity, query);
		return {
			head: ['start', 'gated', 'public'],
			rows: downloads.map((row) => [row.start, row.gated, row.public])
		};
	},
	grants: async (event, query) => {
		const { buckets } = await runConsoleOperation(event, insightsGrants, query);
		return {
			head: ['start', 'started', 'ended'],
			rows: buckets.map((row) => [row.start, row.started, row.ended])
		};
	},
	funnel: async (event, query) => {
		const funnel = await runConsoleOperation(event, insightsFunnel, query);
		return {
			head: ['step', 'requests'],
			rows: (['submitted', 'verified', 'approved', 'downloaded'] as const).flatMap(
				(step): Cell[][] => (funnel[step] === null ? [] : [[step, funnel[step]]])
			)
		};
	},
	decisions: async (event, query) => {
		const { bins, byRule, byStaff } = await runConsoleOperation(event, insightsDecisions, query);
		return {
			head: ['up_to_seconds', 'requests'],
			rows: [
				...bins.map((bin): Cell[] => [bin.upToSeconds, bin.count]),
				['decided_by_rule', byRule],
				['decided_by_person', byStaff]
			]
		};
	},
	arrivals: async (event, query) => {
		const { grid } = await runConsoleOperation(event, insightsArrivals, query);
		return {
			head: ['weekday', 'hour', 'requests'],
			rows: grid.flatMap((row, weekday) =>
				row.map((count, hour): Cell[] => [WEEKDAYS[weekday]!, hour, count])
			)
		};
	},
	'top-downloads': async (event, query) => {
		const { documents } = await runConsoleOperation(event, insightsDownloads, query);
		return {
			head: ['document_id', 'slug', 'title', 'downloads'],
			rows: documents.map((row) => [row.documentId, row.slug, row.title, row.count])
		};
	},
	demand: async (event, query) => {
		const { documents } = await runConsoleOperation(event, insightsDemand, query);
		return {
			head: ['document_id', 'slug', 'title', 'requests'],
			rows: documents.map((row) => [row.documentId, row.slug, row.title, row.count])
		};
	},
	companies: async (event, query) => {
		const { companies } = await runConsoleOperation(event, insightsCompanies, query);
		return {
			head: ['domain', 'requests', 'downloads'],
			rows: companies.map((row) => [row.domain, row.requests, row.downloads])
		};
	}
};

export const GET: RequestHandler = async (event) => {
	redirectForeignNavigation(event, '/admin/insights');
	if (!event.locals.staff) error(403, 'Insights are restricted to staff.');
	const sheet = Object.hasOwn(SHEETS, event.params.metric) ? SHEETS[event.params.metric] : null;
	if (!sheet) error(404, 'Not found');

	const { query } = await insightParamsFrom(getDb(), event.url.searchParams);
	const { head, rows } = await sheet(event, query).catch((cause) => {
		if (cause instanceof OpError && cause.code === 'forbidden') {
			error(403, 'Insights are restricted to approvers and administrators.');
		}
		throw cause;
	});

	const lines = [
		csvRow(head),
		...rows.map((row) => csvRow(row.map((cell) => (cell === null ? null : String(cell)))))
	];
	const span = query.from ? `${query.from}-${query.to}` : `${query.window}-days`;

	return new Response(`${lines.join('\r\n')}\r\n`, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="insights-${event.params.metric}-${span}.csv"`,
			'cache-control': 'no-store'
		}
	});
};
