import { DOCUMENT_TIERS, type DocumentTier } from './content-types';

export const INSIGHT_WINDOWS = [7, 30, 90] as const;
export type InsightWindow = (typeof INSIGHT_WINDOWS)[number];
export const DEFAULT_WINDOW: InsightWindow = 30;
export const MAX_RANGE_DAYS = 1096;
export const DEFAULT_TIMEZONE = 'UTC';

/** Two labels at least: an empty segment would match erased requesters, whose company_domain is ''. */
export const COMPANY_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
export const LABEL_KEY = /^[a-z0-9][a-z0-9_-]*$/;
const DAY = /^[12]\d{3}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A rolling `window` of days ending now, or the calendar days `from` to `to` in `timezone`. */
export type InsightQuery = {
	window?: number;
	from?: string;
	to?: string;
	timezone: string;
	company?: string;
	documentId?: string;
	tier?: DocumentTier;
	label?: string;
};

export type InsightFilters = Pick<InsightQuery, 'company' | 'documentId' | 'tier' | 'label'>;

// An area name only: Postgres reads an offset such as `+02:00` with the opposite sign.
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){1,2}$/;

export function isTimeZone(value: string): boolean {
	if (value === DEFAULT_TIMEZONE) return true;
	if (!ZONE.test(value)) return false;
	try {
		new Intl.DateTimeFormat('en', { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

export function isDay(value: string): boolean {
	if (!DAY.test(value)) return false;
	const date = new Date(`${value}T00:00:00Z`);
	// The runtime reads 31 February as 3 March, and Postgres refuses it.
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** Both days count. */
export function daysBetween(from: string, to: string): number {
	return (
		Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
	);
}

export function isRange(from: string, to: string): boolean {
	if (!isDay(from) || !isDay(to)) return false;
	const days = daysBetween(from, to);
	return days >= 1 && days <= MAX_RANGE_DAYS;
}

/** The calendar day an instant falls on in a timezone, as `YYYY-MM-DD`. */
export function dayIn(date: Date, timezone: string): string {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone: timezone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).formatToParts(date);
	const part = (type: string) => parts.find((entry) => entry.type === type)!.value;
	return `${part('year')}-${part('month')}-${part('day')}`;
}

export const PARAMS = {
	window: 'window',
	from: 'from',
	to: 'to',
	timezone: 'tz',
	company: 'company',
	documentId: 'document',
	tier: 'tier',
	label: 'label',
	compare: 'compare'
} as const;

/** Anything a URL holds that is not a valid value is dropped, never refused: a link stays a page. */
export function parseInsightParams(params: URLSearchParams): {
	query: InsightQuery;
	compare: boolean;
} {
	const text = (key: keyof typeof PARAMS) => params.get(PARAMS[key])?.trim() ?? '';

	const query: InsightQuery = { timezone: DEFAULT_TIMEZONE };
	const timezone = text('timezone');
	if (isTimeZone(timezone)) query.timezone = timezone;

	const from = text('from');
	const to = text('to');
	if (isRange(from, to)) {
		query.from = from;
		query.to = to;
	} else {
		const days = Number(text('window'));
		query.window = INSIGHT_WINDOWS.find((value) => value === days) ?? DEFAULT_WINDOW;
	}

	const company = text('company').toLowerCase();
	if (COMPANY_DOMAIN.test(company)) query.company = company;
	const documentId = text('documentId').toLowerCase();
	if (UUID.test(documentId)) query.documentId = documentId;
	const tier = DOCUMENT_TIERS.find((value) => value === text('tier'));
	if (tier) query.tier = tier;
	const label = text('label');
	if (LABEL_KEY.test(label)) query.label = label;

	return { query, compare: text('compare') !== 'off' };
}

export function insightParams(query: InsightQuery, compare = true): URLSearchParams {
	const params = new URLSearchParams();
	if (query.from && query.to) {
		params.set(PARAMS.from, query.from);
		params.set(PARAMS.to, query.to);
	} else if (query.window !== undefined && query.window !== DEFAULT_WINDOW) {
		params.set(PARAMS.window, String(query.window));
	}
	if (query.timezone !== DEFAULT_TIMEZONE) params.set(PARAMS.timezone, query.timezone);
	if (query.company) params.set(PARAMS.company, query.company);
	if (query.documentId) params.set(PARAMS.documentId, query.documentId);
	if (query.tier) params.set(PARAMS.tier, query.tier);
	if (query.label) params.set(PARAMS.label, query.label);
	if (!compare) params.set(PARAMS.compare, 'off');
	return params;
}

export function hasFilters(query: InsightFilters): boolean {
	return Boolean(query.company || query.documentId || query.tier || query.label);
}

export const DRILL_STAGES = ['verified', 'approved', 'downloaded'] as const;
export type DrillStage = (typeof DRILL_STAGES)[number];

/** What a mark on an insights chart narrows the request list to, on top of the query. */
export type RequestDrill = {
	/** A bucket of the query's span, by its first day. */
	bucket?: string;
	/** 1 is Monday. */
	weekday?: number;
	hour?: number;
	stage?: DrillStage;
	/** A bin of the time to a decision, from 0. */
	wait?: number;
};

export const DRILL_PARAMS = ['bucket', 'weekday', 'hour', 'stage', 'wait'] as const;

export function parseDrillParams(params: URLSearchParams): RequestDrill {
	const whole = (key: string, least: number, most: number) => {
		const text = params.get(key) ?? '';
		const value = Number(text);
		return /^\d+$/.test(text) && value >= least && value <= most ? value : undefined;
	};
	const bucket = params.get('bucket') ?? '';
	return {
		bucket: isDay(bucket) ? bucket : undefined,
		weekday: whole('weekday', 1, 7),
		hour: whole('hour', 0, 23),
		stage: DRILL_STAGES.find((stage) => stage === params.get('stage')),
		wait: whole('wait', 0, 5)
	};
}

/** The request list's address for a mark; the window is always named, so the list is bounded as the chart is. */
export function drillParams(query: InsightQuery, drill: RequestDrill): URLSearchParams {
	const params = insightParams(query);
	if (!query.from) params.set(PARAMS.window, String(query.window ?? DEFAULT_WINDOW));
	for (const key of DRILL_PARAMS) {
		if (drill[key] !== undefined) params.set(key, String(drill[key]));
	}
	params.set('segment', 'all');
	return params;
}
