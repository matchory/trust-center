import { like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscription } from '../../src/lib/server/db/schema';
// Both halves of the chain are driven directly rather than over HTTP, for the
// reason subscriptions.test.ts gives: this suite runs plain Vitest against a
// Testcontainers Postgres with no SvelteKit server behind the routes. Calling
// the action and the handler themselves still pins what the routes do — the
// action's audit write, and the handler's projection of it into a file.
import { actions as subscribeActions } from '../../src/routes/(portal)/subscribe/+page.server';
import { GET } from '../../src/routes/(admin)/admin/audit/export/+server';

let db: Db;
let close: () => Promise<void>;

// The action and the handler both call `getDb()`, a lazy module-level
// singleton: left unmocked each would open a pool nothing in this file closes.
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => db }));

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	// The subscribe action reads the config singleton (baseUrl, locales,
	// defaultLocale) to build the confirmation link. The export handler reads
	// none of it; this is here for the first half of the chain only.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.test',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.test',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

afterAll(async () => {
	// Scoped to the rows this file created, not a table-wide sweep (CLAUDE.md).
	// The `audit_event` rows it also created stay: the ledger is append-only by
	// trigger, which is the property under test one layer down.
	await db.delete(subscription).where(like(subscription.email, 'csv-inject-%'));
	await close();
});

/**
 * A formula-leading value that is unmistakably an execution attempt rather than
 * a value that merely starts with `=`. `cmd|'/c calc'!A0` is the classic DDE
 * payload: Excel resolves it by launching the named program.
 */
const FORMULA_UA = "=cmd|'/c calc'!A0";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function subscribeEvent(email: string, ua: string): any {
	const body = new URLSearchParams({ email, topics: 'advisory' });
	// A fresh address per call, as subscriptions.test.ts does: `subscribe:ip`
	// allows five an hour and this file shares a database with every other.
	const ip = `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

	return {
		request: new Request('https://trust.example.test/', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': ua },
			body: body.toString()
		}),
		locals: { locale: 'de' },
		getClientAddress: () => ip,
		params: {},
		url: new URL('https://trust.example.test/'),
		setHeaders: () => {}
	};
}

async function exportCsv(action: string): Promise<string> {
	const response = await (GET as unknown as (event: unknown) => Promise<Response>)({
		// No FK on `audit_event.actor_id`, so a synthetic staff id is enough to
		// satisfy `requireAdminRole` and the handler's own `audit_export.generated`.
		locals: { staff: { id: '00000000-0000-0000-0000-0000000000ad', role: 'admin' } },
		url: new URL(
			`https://trust.example.test/de/admin/audit/export?action=${encodeURIComponent(action)}`
		),
		request: new Request('https://trust.example.test/de/admin/audit/export')
	});

	expect(response.status).toBe(200);
	return response.text();
}

// `ua` is the only export column carrying free text an unauthenticated stranger
// chose: spec §10.2 confines subscriber personal data to ip, ua and actor_id,
// and of those three only `ua` is unvalidated. `meta` serialises to `{…}`, and
// every other column is an id, an action name or a timestamp — so this is the
// column a formula can arrive in, and the file it arrives in is the one handed
// to an auditor.
describe('the audit CSV export, against a formula-leading User-Agent', () => {
	it('carries the hostile value without making it a live formula', async () => {
		const email = `csv-inject-${Date.now()}@example.test`;
		// Unique per run, so the assertions below cannot be satisfied by another
		// file's row — the ledger is append-only and keeps every previous run's.
		const marker = `MARKER-${Date.now()}`;
		const hostile = `${FORMULA_UA} ${marker}`;

		expect(await subscribeActions.default!(subscribeEvent(email, hostile))).toEqual({
			submitted: true
		});

		const csv = await exportCsv('subscription.requested');

		// First that the row reached the file at all. Without this the two
		// assertions below pass on an export that never contained the value —
		// the shape of vacuous pass CLAUDE.md warns about, where an absence
		// assertion proves nothing about what the code did.
		expect(csv, 'the hostile User-Agent must reach the export').toContain(marker);

		// The defect: the field is emitted as `"=cmd|…"`, and Excel strips those
		// quotes before deciding the cell is a formula. RFC 4180 has no opinion
		// on formula prefixes, so `csvField`'s quoting is not a mitigation.
		expect(csv, 'the cell must not open as a formula').not.toContain(`"${hostile}"`);

		// And the guard's exact shape, so this pins a rule rather than merely
		// forbidding one spelling of the defect.
		expect(csv).toContain(`"'${hostile}"`);
	});
});
