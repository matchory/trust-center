import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	outboundEmail,
	rateLimit
} from '../../src/lib/server/db/schema';
import { limiterAddress } from '../../src/lib/server/http/client-ip';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import { seedDocument } from '../setup/fixtures';

/**
 * Nothing is kept against a person who never confirmed their address: once the
 * link lapses and the sweep removes the request, the address and browser the
 * submission recorded, and the confirmation mail naming them, go with it.
 *
 * Submitted through the request form's own action, so whatever that action
 * records — the request, the mail, the event — is what the sweep is held to.
 */

const LINK_TTL_MINUTES = 30;
const CLIENT = '198.51.100.23';

let db: Db;
let close: () => Promise<void>;
let documentId: string;
const email = `walked-away-${randomUUID()}@third-party.example`;
let requestId: string | undefined;

// The action reaches for the lazy `getDb()` singleton; routed to this file's
// own pool so no second, never-closed pool is opened.
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => db }));

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.test',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		MAGIC_LINK_TTL_MINUTES: String(LINK_TTL_MINUTES),
		OIDC_ISSUER: 'https://idp.example.test',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	documentId = await seedDocument(db, {
		slug: `unconfirmed-${randomUUID().slice(0, 8)}`,
		tier: 'request'
	});
});

afterAll(async () => {
	if (requestId) await db.delete(accessRequest).where(eq(accessRequest.id, requestId));
	await db.delete(outboundEmail).where(inArray(outboundEmail.to, [email]));
	await db
		.delete(rateLimit)
		.where(
			inArray(rateLimit.key, [
				rateLimitKey('request:email', email),
				rateLimitKey('request:ip', limiterAddress(CLIENT))
			])
		);
	await close();
});

function submission() {
	const url = new URL('/en/request?/request', 'https://trust.example.test');
	const body = new FormData();
	body.append('email', email);
	body.append('name', 'Never Confirmed');
	body.append('company', 'Somebody Else Ltd');
	body.append('documents', documentId);
	return {
		url,
		params: {},
		request: new Request(url, {
			method: 'POST',
			body,
			headers: { 'user-agent': 'Unconfirmed submitter browser' }
		}),
		locals: { locale: 'en', pathLocale: 'en', requester: null } as unknown as App.Locals,
		route: { id: '/(portal)/request' },
		getClientAddress: () => CLIENT,
		setHeaders: () => {}
	} as never;
}

it('an unconfirmed request swept after its link lapses leaves no address or browser behind', async () => {
	const { actions } = await import('../../src/routes/(portal)/request/+page.server');
	const { sweepUnverifiedRequests } = await import('../../src/lib/server/jobs');

	expect(await actions.request!(submission())).toMatchObject({ submitted: true });

	const [row] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));
	requestId = row!.id;

	// Past the sweep's horizon (four link lifetimes).
	await db
		.update(accessRequest)
		.set({ createdAt: new Date(Date.now() - LINK_TTL_MINUTES * 5 * 60_000) })
		.where(eq(accessRequest.id, requestId));

	await sweepUnverifiedRequests(db, LINK_TTL_MINUTES);

	// The control: the sweep did remove this request.
	expect(await db.select().from(accessRequest).where(eq(accessRequest.id, requestId))).toEqual([]);

	const kept = await db
		.select({ action: auditEvent.action, ip: auditEvent.ip, ua: auditEvent.ua })
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'access_request'), eq(auditEvent.subjectId, requestId)));
	expect.soft(kept.filter((event) => event.ip !== null || event.ua !== null)).toEqual([]);

	expect(
		await db
			.select({ template: outboundEmail.template })
			.from(outboundEmail)
			.where(eq(outboundEmail.to, email))
	).toEqual([]);
});
