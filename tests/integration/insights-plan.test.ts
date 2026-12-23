import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
	activity,
	arrivals,
	decisions,
	funnel,
	grantFlow,
	headline,
	resolveScope,
	type InsightScope
} from '../../src/lib/server/analytics';
import { schema, type Db } from '../../src/lib/server/db';

let sql: postgres.Sql;
let db: Db;
let logged: { query: string; params: unknown[] }[] = [];

beforeAll(() => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});
});

afterAll(async () => {
	await sql.end();
});

class Undo extends Error {}

const READS = {
	activity: (scope) => activity(db, scope),
	headline: (scope) => headline(db, scope),
	funnel: (scope) => funnel(db, scope),
	decisions: (scope) => decisions(db, scope),
	arrivals: (scope) => arrivals(db, scope),
	grants: (scope) => grantFlow(db, scope)
} satisfies Record<string, (scope: InsightScope) => Promise<unknown>>;

type Metric = keyof typeof READS;
const QUERIES = {
	open: { window: 30, timezone: 'Europe/Berlin' },
	company: { window: 30, timezone: 'Europe/Berlin', company: 'plan-7.example' }
} as const;

type Plans = { chosen: string[]; unsorted: string[] };
const found = {} as Record<keyof typeof QUERIES, Record<Metric, Plans>>;

/** Two years of requests, grants and events, rolled back: the log refuses DELETE. */
beforeAll(async () => {
	const statements: { query: string; params: unknown[]; into: Plans }[] = [];
	for (const [name, query] of Object.entries(QUERIES)) {
		const scope = await resolveScope(db, query);
		const plans = {} as Record<Metric, Plans>;
		for (const [metric, read] of Object.entries(READS)) {
			logged = [];
			await read(scope);
			plans[metric as Metric] = { chosen: [], unsorted: [] };
			for (const entry of logged) {
				if (/ (count|percentile_cont)\(/.test(entry.query)) {
					statements.push({ ...entry, into: plans[metric as Metric] });
				}
			}
		}
		found[name as keyof typeof QUERIES] = plans;
	}

	await sql
		.begin(async (tx) => {
			await tx.unsafe(
				`INSERT INTO requester (email, name, company, company_domain, locale)
				 SELECT 'plan-' || g || '@plan-' || (g % 500) || '.example', 'P', 'C',
				        'plan-' || (g % 500) || '.example', 'en'
				 FROM generate_series(1, 5000) g`
			);
			await tx.unsafe(
				`INSERT INTO access_request (requester_id, status, created_at, decided_at)
				 SELECT r.id, CASE WHEN (r.n + g) % 3 = 0 THEN 'approved' ELSE 'pending' END,
				        now() - ((r.n * 10 + g) % 730) * interval '1 day' - (r.n % 24) * interval '1 hour',
				        CASE WHEN (r.n + g) % 3 = 0
				             THEN now() - ((r.n * 10 + g) % 730) * interval '1 day' END
				 FROM (SELECT id, row_number() OVER () AS n FROM requester
				       WHERE email LIKE 'plan-%') r
				 CROSS JOIN generate_series(1, 10) g`
			);
			await tx.unsafe(
				`INSERT INTO access_grant (requester_id, term_days, granted_at, expires_at)
				 SELECT id, 90, now() - (n % 730) * interval '1 day',
				        now() - (n % 730) * interval '1 day' + interval '90 days'
				 FROM (SELECT id, row_number() OVER () AS n FROM requester
				       WHERE email LIKE 'plan-%') r`
			);
			await tx.unsafe(
				`INSERT INTO audit_event (at, actor_type, actor_id, action, meta)
				 SELECT now() - (g % 730) * interval '1 day', 'requester', gen_random_uuid()::text,
				        CASE WHEN g % 20 = 0 THEN 'document.downloaded' ELSE 'plan.filler.' || (g % 40) END,
				        '{"tier":"nda"}'::jsonb
				 FROM generate_series(1, 100000) g`
			);
			for (const table of ['requester', 'access_request', 'access_grant', 'audit_event']) {
				await tx.unsafe(`ANALYZE ${table}`);
			}
			const explain = async (statement: (typeof statements)[number]) => {
				const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
				return rows.map((row) => row['QUERY PLAN']).join('\n');
			};
			for (const statement of statements) statement.into.chosen.push(await explain(statement));
			await tx.unsafe('SET LOCAL enable_sort = off');
			for (const statement of statements) statement.into.unsorted.push(await explain(statement));
			throw new Undo();
		})
		.catch((error: unknown) => {
			if (!(error instanceof Undo)) throw error;
		});
}, 120_000);

const all = (pick: (plans: Plans) => string[], metrics = Object.keys(READS) as Metric[]) =>
	(Object.keys(QUERIES) as (keyof typeof QUERIES)[]).flatMap((query) =>
		metrics.flatMap((metric) =>
			pick(found[query][metric]).map((plan) => ({ of: `${metric}, ${query}`, plan }))
		)
	);

// Grouping by a local day orders nothing: with sorts priced out, a `Sort` is left only where the
// query needs one.
it('no figure needs its rows sorted', () => {
	const plans = all((plans) => plans.unsorted);
	expect(plans).toHaveLength(18);
	for (const { of, plan } of plans) expect(plan, of).not.toContain('Sort');
});

it('finds the requests of a period by an index, never by reading the table', () => {
	for (const { of, plan } of all((plans) => plans.chosen)) {
		expect(plan, of).not.toContain('Seq Scan on access_request');
	}
});

it('finds a company’s people by its domain', () => {
	const metrics = Object.keys(READS) as Metric[];
	for (const metric of metrics) {
		for (const plan of found.company[metric].chosen) {
			expect(plan, metric).toContain('requester_company_domain_idx');
			expect(plan, metric).not.toContain('Seq Scan');
		}
	}
});
