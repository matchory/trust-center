import { randomUUID } from 'node:crypto';
import { desc, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, subscription } from '../../src/lib/server/db/schema';
import { actions as subscribeActions } from '../../src/routes/(portal)/subscribe/+page.server';
import { GET } from '../../src/routes/(admin)/admin/audit/export/+server';
import { GET as GET_REQUESTS } from '../../src/routes/(admin)/admin/requests/export/+server';

let db: Db;
let close: () => Promise<void>;

// Unmocked, `getDb()` would open a pool nothing here closes.
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => db }));

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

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
	await db.delete(subscription).where(like(subscription.email, 'csv-inject-%'));
	await close();
});

const FORMULA_UA = "=cmd|'/c calc'!A0";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function subscribeEvent(email: string, ua: string): any {
	const body = new URLSearchParams({ email, topics: 'advisory' });
	// A fresh address per call: `subscribe:ip` allows five an hour.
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

async function exportCsv(filter: Record<string, string>): Promise<string> {
	const response = await (GET as unknown as (event: unknown) => Promise<Response>)({
		locals: { staff: { id: '00000000-0000-0000-0000-0000000000ad', role: 'admin' } },
		url: new URL(`https://trust.example.test/de/admin/audit/export?${new URLSearchParams(filter)}`),
		request: new Request('https://trust.example.test/de/admin/audit/export')
	});

	expect(response.status).toBe(200);
	return response.text();
}

describe('the audit CSV export, against a formula-leading User-Agent', () => {
	it('carries the hostile value without making it a live formula', async () => {
		const email = `csv-inject-${Date.now()}@example.test`;
		// Unique per run: the append-only ledger keeps other rows.
		const marker = `MARKER-${Date.now()}`;
		const hostile = `${FORMULA_UA} ${marker}`;

		expect(await subscribeActions.default!(subscribeEvent(email, hostile))).toEqual({
			submitted: true
		});

		const csv = await exportCsv({ action: 'subscription.requested' });

		// Without this the assertions below would pass on an export that never held the value.
		expect(csv, 'the hostile User-Agent must reach the export').toContain(marker);

		// Excel strips CSV quotes before deciding a cell is a formula, so quoting is no protection.
		expect(csv, 'the cell must not open as a formula').not.toContain(`"${hostile}"`);

		expect(csv).toContain(`"'${hostile}"`);
	});
});

describe('the event an export writes', () => {
	it.each(['document', 'requester'])(
		'says the export was narrowed to one %s, but not to which',
		async (subjectType) => {
			const subjectId = randomUUID();
			await exportCsv({ subjectType, subjectId });

			const [event] = await db
				.select({ meta: auditEvent.meta })
				.from(auditEvent)
				.where(eq(auditEvent.action, 'audit_export.generated'))
				.orderBy(desc(auditEvent.seq))
				.limit(1);
			expect(event!.meta).toMatchObject({ filterSubjectType: subjectType });
			expect(JSON.stringify(event!.meta)).not.toContain(subjectId);
		}
	);

	it('says which document, tier and instant a chart narrowed the log to', async () => {
		const documentId = randomUUID();
		const since = '2026-12-01T10:30:00.000Z';
		await exportCsv({ document: documentId, tier: 'nda', since });

		const [event] = await db
			.select({ meta: auditEvent.meta })
			.from(auditEvent)
			.where(eq(auditEvent.action, 'audit_export.generated'))
			.orderBy(desc(auditEvent.seq))
			.limit(1);
		expect(event!.meta).toMatchObject({ filterDocumentId: documentId, filterTier: 'nda', since });
	});

	it('says by what a request export was narrowed, and never names the company', async () => {
		const response = await (GET_REQUESTS as unknown as (event: unknown) => Promise<Response>)({
			locals: { staff: { id: '00000000-0000-0000-0000-0000000000ad', role: 'admin' } },
			url: new URL(
				'https://trust.example.test/de/admin/requests/export' +
					'?from=2026-12-01&to=2026-12-07&company=narrow.example&stage=approved&segment=all'
			),
			request: new Request('https://trust.example.test/de/admin/requests/export'),
			getClientAddress: () => '10.0.0.1'
		});
		expect(response.status).toBe(200);

		const [event] = await db
			.select({ meta: auditEvent.meta })
			.from(auditEvent)
			.where(eq(auditEvent.action, 'request_export.generated'))
			.orderBy(desc(auditEvent.seq))
			.limit(1);
		expect(event!.meta).toEqual({
			segment: 'all',
			narrowedBy: ['company', 'stage'],
			from: '2026-12-01T00:00:00.000Z',
			to: '2026-12-08T00:00:00.000Z',
			rowCount: 0
		});
	});
});
