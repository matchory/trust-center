import { z } from 'zod';
import { DOCUMENT_TIERS } from '../../content-types';
import {
	COMPANY_DOMAIN,
	DEFAULT_TIMEZONE,
	isDay,
	isRange,
	isTimeZone,
	LABEL_KEY,
	MAX_RANGE_DAYS,
	type InsightQuery
} from '../../insights';
import {
	activity,
	arrivals,
	companies,
	DECISION_BINS,
	decisions,
	demand,
	downloads,
	funnel,
	grantFlow,
	headline,
	previousScope,
	resolveScope,
	type InsightScope
} from '../analytics';
import { pgErrorCode } from '../db/errors';
import { defineOperation, type OpContext } from './define';
import { OpError } from './errors';

const scopeFields = {
	window: z
		.number()
		.int()
		.min(1)
		.max(MAX_RANGE_DAYS)
		.optional()
		.describe('A rolling number of days ending now. 30 when neither this nor from and to is sent.'),
	from: z
		.string()
		.optional()
		.describe('The first calendar day counted, YYYY-MM-DD in the timezone. Sent with to.'),
	to: z.string().optional().describe('The last calendar day counted, YYYY-MM-DD in the timezone.'),
	timezone: z
		.string()
		.default(DEFAULT_TIMEZONE)
		.describe('An IANA timezone name, such as Europe/Berlin: days, weeks and hours are cut in it.'),
	company: z
		.string()
		.optional()
		.describe('Only requesters at this company domain. Public downloads have no requester.'),
	documentId: z.string().uuid().optional().describe('Only what concerns this document.'),
	tier: z.enum(DOCUMENT_TIERS).optional().describe('Only what concerns this tier.'),
	label: z
		.string()
		.optional()
		.describe('Only requesters whose company domain carries this label, by its key.')
};

type ScopeInput = {
	window?: number;
	from?: string;
	to?: string;
	timezone: string;
	company?: string;
	label?: string;
};

function checkScope(input: ScopeInput, issue: (field: string, message: string) => void): void {
	if (!isTimeZone(input.timezone)) issue('timezone', 'is not an IANA timezone name');
	if (input.from === undefined && input.to !== undefined) issue('from', 'is needed with to');
	if (input.from !== undefined) {
		if (input.window !== undefined) issue('window', 'cannot be sent with from and to');
		if (!isDay(input.from)) issue('from', 'must be a day as YYYY-MM-DD');
		else if (input.to === undefined) issue('to', 'is needed with from');
		else if (!isDay(input.to)) issue('to', 'must be a day as YYYY-MM-DD');
		else if (!isRange(input.from, input.to)) {
			issue('to', `must be on or after from, and at most ${MAX_RANGE_DAYS} days in all`);
		}
	}
	if (input.company !== undefined && !COMPANY_DOMAIN.test(input.company)) {
		issue('company', 'must be a domain');
	}
	if (input.label !== undefined && !LABEL_KEY.test(input.label)) {
		issue('label', 'must be a label key');
	}
}

const scoped = <T extends z.ZodRawShape>(extra: T) =>
	z
		.object({ ...scopeFields, ...extra })
		.superRefine((input, ctx) =>
			checkScope(input as ScopeInput, (field, message) =>
				ctx.addIssue({ code: 'custom', path: [field], message })
			)
		);

const scopeInput = scoped({});
const comparable = scoped({
	compare: z
		.boolean()
		.default(false)
		.describe('Also count the span of the same length that ends where this one begins.')
});
const ranked = (most: number) => scoped({ limit: z.number().int().min(1).max(100).default(most) });

const period = z.object({
	from: z.string().describe('The first instant counted.'),
	to: z.string().describe('The instant the count ends before; now, for a rolling window.'),
	timezone: z.string(),
	days: z.number()
});

const periodOf = (scope: InsightScope) => ({
	from: scope.since.toISOString(),
	to: scope.until.toISOString(),
	timezone: scope.timezone,
	days: scope.days
});

function queryOf(input: z.infer<typeof scopeInput>): InsightQuery {
	return {
		...input,
		company: input.company?.toLowerCase(),
		documentId: input.documentId?.toLowerCase()
	};
}

/** Postgres and the runtime each carry a timezone database, and a name may be in one only. */
async function counted<T>(
	ctx: OpContext,
	input: z.infer<typeof scopeInput>,
	count: (scope: InsightScope) => Promise<T>
): Promise<T> {
	try {
		return await count(await resolveScope(ctx.db, queryOf(input), ctx.now));
	} catch (cause) {
		if (pgErrorCode(cause) === '22023') {
			throw new OpError('invalid', { field: 'timezone', detail: 'is not a timezone known here' });
		}
		throw cause;
	}
}

const read = {
	role: 'approver',
	scope: 'insights:read',
	readOnly: true,
	agent: 'allowed'
} as const;

const SPAN =
	' Counts a rolling window of days ending now, or the calendar days from and to in a timezone,' +
	' narrowed by company, document, tier or label.';

const headlineFigures = z.object({
	period,
	requests: z
		.number()
		.describe(
			'Requests submitted. One whose address is not confirmed counts until it is deleted, four lifetimes of the confirmation link after it was submitted.'
		),
	decided: z.number().describe('Of those, approved or denied by now. An erasure is no decision.'),
	approved: z.number(),
	medianDecisionSeconds: z
		.number()
		.nullable()
		.describe('The median wait from submission to decision; null when nothing was decided.'),
	downloads: z.number().describe('Files downloaded, public ones included.')
});

export const insightsHeadline = defineOperation({
	name: 'insights.headline',
	title: 'Read headline figures',
	summary:
		'Requests submitted, how many were decided and approved, the median time to a decision, and downloads.' +
		SPAN,
	...read,
	input: comparable,
	output: headlineFigures.extend({ previous: headlineFigures.nullable() }),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => {
			const before = input.compare ? await previousScope(ctx.db, scope) : null;
			const [current, previous] = await Promise.all([
				headline(ctx.db, scope),
				before && headline(ctx.db, before)
			]);
			return {
				period: periodOf(scope),
				...current,
				previous: before && previous ? { period: periodOf(before), ...previous } : null
			};
		})
});

const bucketUnit = z.enum(['day', 'week', 'month']);
const bucketStart = z
	.string()
	.describe('The first calendar day of the bucket in the timezone; a week begins on Monday.');

export const insightsActivity = defineOperation({
	name: 'insights.activity',
	title: 'Read activity over time',
	summary:
		'Requests and downloads per day, week or month. A request is counted where it was submitted and by where it stands today; a download by the tier the file had.' +
		SPAN,
	...read,
	input: scopeInput,
	output: z.object({
		period,
		unit: bucketUnit,
		requests: z.array(
			z.object({
				start: bucketStart,
				approved: z.number(),
				denied: z.number(),
				open: z.number().describe('Unverified, waiting, or closed by an erasure.')
			})
		),
		downloads: z.array(z.object({ start: bucketStart, gated: z.number(), public: z.number() }))
	}),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			...(await activity(ctx.db, scope))
		}))
});

const funnelFigures = z.object({
	period,
	submitted: z
		.number()
		.describe(
			'Includes requests deleted because nobody confirmed the address, except under a filter.'
		),
	verified: z
		.number()
		.nullable()
		.describe(
			'The requester confirmed the address. Null under a filter: a deleted request can no longer be matched to one.'
		),
	approved: z.number(),
	downloaded: z
		.number()
		.describe('Approved, and the requester downloaded a gated file after the decision.')
});

export const insightsFunnel = defineOperation({
	name: 'insights.funnel',
	title: 'Read the request funnel',
	summary:
		'Of the requests submitted, how many were verified, approved and followed by a download.' +
		SPAN,
	...read,
	input: comparable,
	output: funnelFigures.extend({ previous: funnelFigures.nullable() }),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => {
			const before = input.compare ? await previousScope(ctx.db, scope) : null;
			const [current, previous] = await Promise.all([
				funnel(ctx.db, scope),
				before && funnel(ctx.db, before)
			]);
			return {
				period: periodOf(scope),
				...current,
				previous: before && previous ? { period: periodOf(before), ...previous } : null
			};
		})
});

export const insightsDecisions = defineOperation({
	name: 'insights.decisions',
	title: 'Read time to a decision',
	summary:
		'How long the decided requests waited from submission, in bins, and how many a rule decided and how many a person.' +
		SPAN,
	...read,
	input: scopeInput,
	output: z.object({
		period,
		bins: z.array(
			z.object({
				upToSeconds: z.number().nullable().describe('Null for the last bin: everything slower.'),
				count: z.number()
			})
		),
		byRule: z.number(),
		byStaff: z.number()
	}),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => {
			const { bins, byRule, byStaff } = await decisions(ctx.db, scope);
			return {
				period: periodOf(scope),
				bins: bins.map((count, index) => ({ upToSeconds: DECISION_BINS[index] ?? null, count })),
				byRule,
				byStaff
			};
		})
});

export const insightsArrivals = defineOperation({
	name: 'insights.arrivals',
	title: 'Read when requests arrive',
	summary: 'Requests by the weekday and hour they were submitted at, in the timezone.' + SPAN,
	...read,
	input: scopeInput,
	output: z.object({
		period,
		grid: z
			.array(z.array(z.number()))
			.describe('Seven rows from Monday, each with the counts of its twenty-four hours.')
	}),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			grid: await arrivals(ctx.db, scope)
		}))
});

export const insightsGrants = defineOperation({
	name: 'insights.grants',
	title: 'Read grants over time',
	summary:
		'Grants whose access began, and those that were revoked or lapsed after it did, per day, week or month. One that waits for an agreement has not begun. By document, every grant that covers it today.' +
		SPAN,
	...read,
	input: scopeInput,
	output: z.object({
		period,
		unit: bucketUnit,
		buckets: z.array(z.object({ start: bucketStart, started: z.number(), ended: z.number() }))
	}),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			...(await grantFlow(ctx.db, scope, ctx.now))
		}))
});

const rankedDocuments = z.object({
	period,
	documents: z.array(
		z.object({
			documentId: z.string(),
			slug: z.string().nullable().describe('Null once the document is deleted.'),
			title: z.string().nullable(),
			count: z.number()
		})
	)
});

export const insightsDownloads = defineOperation({
	name: 'insights.downloads',
	title: 'Read the most downloaded documents',
	summary: 'The documents downloaded most, public downloads included.' + SPAN,
	...read,
	input: ranked(10),
	output: rankedDocuments,
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			documents: await downloads(ctx.db, scope, { limit: input.limit, locale: ctx.locale })
		}))
});

export const insightsDemand = defineOperation({
	name: 'insights.demand',
	title: 'Read the most requested documents',
	summary:
		'The documents access requests asked for by name most. A request for a whole tier names no document.' +
		SPAN,
	...read,
	input: ranked(10),
	output: rankedDocuments,
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			documents: await demand(ctx.db, scope, { limit: input.limit, locale: ctx.locale })
		}))
});

export const insightsCompanies = defineOperation({
	name: 'insights.companies',
	title: 'Read the most active companies',
	summary:
		'The company domains whose requesters submitted the most requests and downloaded the most files. An erased requester counts for no company.' +
		SPAN,
	...read,
	input: ranked(20),
	output: z.object({
		period,
		companies: z.array(
			z.object({ domain: z.string(), requests: z.number(), downloads: z.number() })
		)
	}),
	run: (ctx, input) =>
		counted(ctx, input, async (scope) => ({
			period: periodOf(scope),
			companies: await companies(ctx.db, scope, { limit: input.limit })
		}))
});

export const INSIGHT_OPERATIONS = [
	insightsHeadline,
	insightsActivity,
	insightsFunnel,
	insightsDecisions,
	insightsArrivals,
	insightsGrants,
	insightsDownloads,
	insightsDemand,
	insightsCompanies
];
