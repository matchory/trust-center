import { randomUUID } from 'node:crypto';
import { and, eq, inArray, notExists, sql } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthAssertionJti,
	oauthClient,
	oauthGrant,
	oauthToken,
	staffUser
} from '../../src/lib/server/db/schema';
import { lowerRole } from '../../src/lib/server/ops/run';
import { CLAUDE_CLIENT_ID, MAX_ASSERTION_LENGTH } from '../../src/lib/server/oauth/assertion';
import type { DocumentResponse } from '../../src/lib/server/oauth/clients';
import { exchangeAssertion, REVOKED_DESCRIPTION } from '../../src/lib/server/oauth/enterprise';
import { OAuthError } from '../../src/lib/server/oauth/errors';
import {
	createGrant,
	listBlockedIssuerGrants,
	reallowGrant,
	revokeGrant,
	revokeStaffGrants
} from '../../src/lib/server/oauth/grants';
import {
	revokeByToken,
	sweepOAuthTokens,
	verifyAccessToken as verifyAnyAccessToken
} from '../../src/lib/server/oauth/tokens';

/**
 * A Claude-issued assertion exchanged for an access token acting as a staff
 * member (enterprise-managed auth spec §The grant, §Replay): finding the
 * person, the sign-in window, revocation that sticks, and one grant and one
 * spent `jti` however many exchanges race.
 */
let db: Db;
let close: () => Promise<void>;
const staff: string[] = [];
const issuers: string[] = [];

const BASE = 'https://trust.example.com';
const MCP = `${BASE}/mcp`;
const API = `${BASE}/api/v2`;
// One issuer per run: the jti table and the grant index are keyed on it, so
// another run's leftovers can never read as this one's.
const ISS = `https://identity.anthropic.com/issuers/test-${randomUUID()}`;
const OTHER_ISS = `https://identity.anthropic.com/issuers/other-${randomUUID()}`;
// The sweep's rows only, so no exchange's spent id is counted among them.
const SWEEP_ISS = `https://identity.anthropic.com/issuers/sweep-${randomUUID()}`;
issuers.push(ISS, OTHER_ISS, SWEEP_ISS);

/** Every token here is a grant's: narrowed, so a case reads `grantId` without a guard. */
async function verifyAccessToken(...args: Parameters<typeof verifyAnyAccessToken>) {
	const verified = await verifyAnyAccessToken(...args);
	if (verified.kind !== 'grant') throw new Error('a service principal token');
	return verified;
}

let key: { privateKey: CryptoKey; jwk: JWK };
const keys = async () => ({ keys: [key.jwk] });

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MCP_ENABLED: 'true',
		API_ENABLED: 'true',
		AGENT_TRUSTED_ISSUERS: ISS,
		AGENT_EMAIL_DOMAINS: 'example.com'
	});
	({ db, close } = createDb(url));
	const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
	key = { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: 'test', alg: 'ES256' } };
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	if (staff.length > 0) {
		const grants = db
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(inArray(oauthGrant.staffUserId, staff));
		await db.delete(oauthToken).where(inArray(oauthToken.grantId, grants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.staffUserId, staff));
	}
	// Claude's client row is shared by every exchange on this database; it goes
	// only when no grant names it any more.
	await db
		.delete(oauthClient)
		.where(
			and(
				eq(oauthClient.clientIdUrl, CLAUDE_CLIENT_ID),
				notExists(
					db
						.select({ id: oauthGrant.id })
						.from(oauthGrant)
						.where(eq(oauthGrant.clientId, oauthClient.id))
				)
			)
		);
	await db.delete(oauthAssertionJti).where(inArray(oauthAssertionJti.issuer, issuers));
	if (staff.length > 0) await db.delete(staffUser).where(inArray(staffUser.id, staff));
	await close();
});

/** Claude's metadata document, counting its fetches. */
function claudeDocument() {
	const calls: string[] = [];
	const fetchDocument = async (url: URL): Promise<DocumentResponse> => {
		calls.push(url.href);
		return {
			status: 200,
			cacheControl: 'max-age=600',
			body: JSON.stringify({
				client_id: CLAUDE_CLIENT_ID,
				client_name: 'Claude',
				redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
				token_endpoint_auth_method: 'none'
			})
		};
	};
	return { calls, clientFetch: { fetchDocument, resolveHost: async () => ['160.79.104.10'] } };
}

async function person(
	input: { email?: string; lastLoginAt?: Date | null; role?: 'admin' | 'approver' } = {}
) {
	const email = input.email ?? `agent-${randomUUID()}@example.com`;
	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email,
			name: 'A Person',
			role: input.role ?? 'approver',
			lastLoginAt: input.lastLoginAt === undefined ? new Date() : input.lastLoginAt
		})
		.returning({ id: staffUser.id });
	staff.push(row!.id);
	return { id: row!.id, email };
}

async function assertion(email: string, overrides: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);
	return new SignJWT({
		iss: ISS,
		sub: 'opaque-subject',
		aud: BASE,
		client_id: CLAUDE_CLIENT_ID,
		email,
		resource: MCP,
		iat: now,
		exp: now + 300,
		jti: randomUUID(),
		...overrides
	})
		.setProtectedHeader({ alg: 'ES256', kid: 'test', typ: 'oauth-id-jag+jwt' })
		.sign(key.privateKey);
}

function exchange(
	signed: string,
	overrides: Partial<Parameters<typeof exchangeAssertion>[1]> = {},
	on: Db = db
) {
	return exchangeAssertion(on, {
		assertion: signed,
		clientIdUrl: CLAUDE_CLIENT_ID,
		keys,
		clientFetch: claudeDocument().clientFetch,
		trustedIssuers: [ISS],
		emailDomains: ['example.com'],
		agentSignInMaxAgeDays: 7,
		...overrides
	});
}

/**
 * `db` with its `transaction` replaced by `around`, every other member passed
 * through: how a test puts something just before, or inside, the exchange's
 * transaction.
 */
function aroundTransaction(
	target: Db,
	around: (inner: Db, run: (tx: Db) => Promise<unknown>) => Promise<unknown>
): Db {
	return new Proxy(target, {
		get(inner, property) {
			if (property === 'transaction') {
				return (run: (tx: Db) => Promise<unknown>) => around(inner, run);
			}
			const value = Reflect.get(inner, property, inner);
			return typeof value === 'function' ? value.bind(inner) : value;
		}
	});
}

/**
 * `db` whose exchange transaction runs `before` (with the pool, outside the
 * transaction) after the person's lock and the jti insert, just before the
 * grants are read.
 */
function afterJtiInsert(target: Db, before: (inner: Db) => Promise<void>): Db {
	const deferred = <T extends object>(builder: T, run: () => Promise<void>): T =>
		new Proxy(builder, {
			get(inner, property) {
				const value = Reflect.get(inner, property, inner);
				if (property === 'then') {
					return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
						run().then(() => (inner as PromiseLike<unknown>).then(resolve, reject), reject);
				}
				if (typeof value !== 'function') return value;
				return (...args: unknown[]) => {
					const result = value.apply(inner, args);
					return typeof result === 'object' && result !== null
						? deferred(result as object, run)
						: result;
				};
			}
		});
	return aroundTransaction(target, (inner, run) =>
		inner.transaction((tx) =>
			run(
				new Proxy(tx as unknown as Db, {
					get(txInner, txProperty) {
						const value = Reflect.get(txInner, txProperty, txInner);
						if (txProperty === 'insert') {
							return (into: Parameters<Db['insert']>[0]) => {
								const builder = txInner.insert(into);
								if (into !== oauthAssertionJti) return builder;
								return deferred(builder, () => before(inner));
							};
						}
						return typeof value === 'function' ? value.bind(txInner) : value;
					}
				})
			)
		)
	);
}

async function refusal(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error as { code: string; description: string };
	}
	throw new Error('expected a refusal');
}

const grantsOf = (staffId: string) =>
	db.select().from(oauthGrant).where(eq(oauthGrant.staffUserId, staffId));

const createdEvents = (grantIds: string[]) =>
	db
		.select()
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'oauth_grant.created'), inArray(auditEvent.subjectId, grantIds))
		);

const revokedEvents = (grantId: string) =>
	db
		.select()
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'oauth_grant.revoked'), eq(auditEvent.subjectId, grantId)))
		.orderBy(auditEvent.seq);

async function onlyGrant(staffId: string) {
	const rows = await grantsOf(staffId);
	expect(rows).toHaveLength(1);
	return rows[0]!;
}

async function onlyGrantByEmail(email: string) {
	const [row] = await db.select().from(staffUser).where(eq(staffUser.email, email));
	return onlyGrant(row!.id);
}

describe('exchangeAssertion', () => {
	it('records where the grant was first made from', async () => {
		const { email } = await person();
		await exchange(await assertion(email), { caller: { ip: '203.0.113.9', ua: 'claude-test' } });
		const created = await createdEvents([(await onlyGrantByEmail(email)).id]);
		expect(created[0]).toMatchObject({ ip: '203.0.113.9', ua: 'claude-test' });
	});

	it('issues an access token and no refresh token', async () => {
		const { id, email } = await person();
		const tokens = await exchange(await assertion(email));

		expect(tokens).toEqual({
			access_token: expect.stringMatching(/^tca_/),
			token_type: 'Bearer',
			expires_in: 900
		});
		const grant = await onlyGrant(id);
		expect(grant).toMatchObject({
			issuer: ISS,
			consentedRole: 'admin',
			resource: MCP,
			clientHost: 'claude.ai',
			revokedAt: null
		});
		const verified = await verifyAccessToken(db, tokens.access_token, MCP);
		expect(verified.staffId).toBe(id);
		expect(verified.grantId).toBe(grant.id);

		const created = await createdEvents([grant.id]);
		expect(created).toHaveLength(1);
		expect(created[0]!.actorType).toBe('staff');
		expect(created[0]!.actorId).toBe(id);
		// Through Claude, so the log says the grant came from it and not from a console click.
		expect(created[0]!.actorGrantId).toBe(grant.id);
		expect(created[0]!.actorClientHost).toBe('claude.ai');
		expect(created[0]!.meta).toEqual({ clientHost: 'claude.ai', resource: MCP, issuer: ISS });
		const naming = await db
			.select({ id: auditEvent.id })
			.from(auditEvent)
			.where(sql`${auditEvent.meta}::text ilike ${'%' + email + '%'}`);
		expect(naming).toEqual([]);
	});

	it('records every exchange, as the person through Claude', async () => {
		const { id, email } = await person();
		const caller = { ip: '203.0.113.10', ua: 'claude-test' };
		await exchange(await assertion(email), { caller });
		await exchange(await assertion(email), { caller });
		const grant = await onlyGrant(id);

		const exchanged = await db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.action, 'oauth_grant.assertion_exchanged'),
					eq(auditEvent.subjectId, grant.id)
				)
			);
		expect(exchanged).toHaveLength(2);
		for (const event of exchanged) {
			expect(event).toMatchObject({
				actorType: 'staff',
				actorId: id,
				actorGrantId: grant.id,
				actorClientHost: 'claude.ai',
				subjectType: 'oauth_grant',
				ip: '203.0.113.10',
				ua: 'claude-test',
				meta: { clientHost: 'claude.ai', issuer: ISS }
			});
		}
	});

	it('a refused exchange records no exchange', async () => {
		const { id, email } = await person();
		await exchange(await assertion(email));
		const grant = await onlyGrant(id);
		await revokeGrant(db, { grantId: grant.id, byStaffId: id });
		await refusal(exchange(await assertion(email)));

		const exchanged = await db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.action, 'oauth_grant.assertion_exchanged'),
					eq(auditEvent.subjectId, grant.id)
				)
			);
		expect(exchanged).toHaveLength(1);
	});

	it('creates an issuer grant at the clock, not at its transaction’s start', async () => {
		const { id, email } = await person();
		let started: Date | undefined;
		const slow = aroundTransaction(db, (inner, run) =>
			inner.transaction(async (tx) => {
				const [row] = await tx.execute<{ now: string }>(sql`select now()::text as now`);
				started = new Date(row!.now);
				await tx.execute(sql`select pg_sleep(0.3)`);
				return run(tx as unknown as Db);
			})
		);
		await exchange(await assertion(email), {}, slow);
		const grant = await onlyGrant(id);
		expect(grant.createdAt.getTime() - started!.getTime()).toBeGreaterThanOrEqual(300);
	});

	it('a second exchange reuses the grant', async () => {
		const { id, email } = await person();
		await exchange(await assertion(email));
		const first = await onlyGrant(id);
		const tokens = await exchange(await assertion(email));

		expect((await verifyAccessToken(db, tokens.access_token, MCP)).grantId).toBe(first.id);
		await onlyGrant(id);
		expect(await createdEvents([first.id])).toHaveLength(1);
	});

	it('names the resource the assertion was for', async () => {
		const { id, email } = await person();
		await exchange(await assertion(email, { resource: API }));
		expect((await onlyGrant(id)).resource).toBe(API);
	});

	it('replayed: refused', async () => {
		const { email } = await person();
		const signed = await assertion(email);
		await exchange(signed);
		expect(await refusal(exchange(signed))).toMatchObject({
			code: 'invalid_grant',
			description: 'assertion already used'
		});
	});

	it('replayed concurrently: one token', async () => {
		const { id, email } = await person();
		const signed = await assertion(email);
		const results = await Promise.allSettled([exchange(signed), exchange(signed)]);

		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
		expect(refused.reason).toMatchObject({ code: 'invalid_grant' });
		const grant = await onlyGrant(id);
		const tokens = await db.select().from(oauthToken).where(eq(oauthToken.grantId, grant.id));
		expect(tokens).toHaveLength(1);
	});

	it('first exchanges race: one grant', async () => {
		const { id, email } = await person();
		const results = await Promise.allSettled([
			exchange(await assertion(email)),
			exchange(await assertion(email))
		]);

		expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
		const grant = await onlyGrant(id);
		expect(await createdEvents([grant.id])).toHaveLength(1);
	});

	it('a failed issuance leaves the assertion unspent', async () => {
		const { email } = await person();
		const signed = await assertion(email);
		const failing = aroundTransaction(db, (inner, run) =>
			inner.transaction(async (tx) => {
				const result = await run(tx as unknown as Db);
				throw new Error('injected fault', { cause: result });
			})
		);
		await expect(exchange(signed, {}, failing)).rejects.toThrow('injected fault');

		await expect(exchange(signed)).resolves.toMatchObject({ token_type: 'Bearer' });
	});

	it('email matching', async () => {
		const { id } = await person({ email: `Alex.Smith+tc-${randomUUID()}@Example.com` });
		const [row] = await db
			.select({ email: staffUser.email })
			.from(staffUser)
			.where(eq(staffUser.id, id));
		const lower = row!.email.toLowerCase();
		const [local, domain] = lower.split('@') as [string, string];

		await exchange(await assertion(lower));
		expect((await onlyGrant(id)).issuer).toBe(ISS);

		const withoutDot = `${local.replace('.', '')}@${domain}`;
		const withoutTag = `${local.slice(0, local.indexOf('+'))}@${domain}`;
		for (const email of [withoutDot, withoutTag]) {
			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied'
			});
		}
	});

	describe('identity', () => {
		it('refuses an address with any non-ASCII character', async () => {
			const { email } = await person();
			const kelvin = email.replace('agent', '\u212Agent');
			expect(await refusal(exchange(await assertion(kelvin)))).toMatchObject({
				code: 'access_denied',
				description: 'email is not a plain address'
			});
		});

		it('folds case by ASCII only, so a Kelvin sign is not a k', async () => {
			// U+212A lowercases to `k` in most collations, so the old comparison
			// let an assertion for `k…` find this row.
			const suffix = randomUUID();
			await person({ email: `\u212A-${suffix}@example.com` });
			expect(await refusal(exchange(await assertion(`k-${suffix}@example.com`)))).toMatchObject({
				code: 'access_denied',
				description: 'no single person has this email'
			});
		});

		it('refuses an assertion its issuer marks unverified', async () => {
			const { id, email } = await person();
			expect(
				await refusal(exchange(await assertion(email, { email_verified: false })))
			).toMatchObject({ code: 'access_denied', description: 'email is not verified' });
			expect(await grantsOf(id)).toEqual([]);
		});

		it('pins the subject, and a live grant serves no other', async () => {
			const { id, email } = await person();
			const sub = `subject-${randomUUID()}`;
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			await exchange(await assertion(email, { sub }));
			expect((await onlyGrant(id)).subject).toBe(sub);

			expect(
				await refusal(exchange(await assertion(email, { sub: `subject-${randomUUID()}` })))
			).toMatchObject({
				code: 'access_denied',
				description: 'assertion subject differs from the connected one'
			});
			await exchange(await assertion(email, { sub }));
			await onlyGrant(id);

			// Never in the log or the audit trail.
			expect(JSON.stringify(warn.mock.calls)).not.toContain(sub);
			const naming = await db
				.select({ id: auditEvent.id })
				.from(auditEvent)
				.where(sql`${auditEvent.meta}::text like ${'%' + sub + '%'}`);
			expect(naming).toEqual([]);
		});

		it('pins the subject across resources of the same issuer', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email, { sub: 'subject-one' }));
			expect(
				await refusal(exchange(await assertion(email, { sub: 'subject-two', resource: API })))
			).toMatchObject({
				code: 'access_denied',
				description: 'assertion subject differs from the connected one'
			});
			await onlyGrant(id);
			// The same subject is welcome on the other resource.
			await exchange(await assertion(email, { sub: 'subject-one', resource: API }));
			expect(await grantsOf(id)).toHaveLength(2);
		});

		it('a grant its agent ended does not pin the subject', async () => {
			const { id, email } = await person();
			const tokens = await exchange(await assertion(email, { sub: 'subject-one' }));
			await revokeByToken(db, tokens.access_token);
			await exchange(await assertion(email, { sub: 'subject-two', resource: API }));
			expect((await grantsOf(id)).filter((row) => row.revokedAt === null)).toMatchObject([
				{ subject: 'subject-two', resource: API }
			]);
		});

		it('a grant made after "Allow again" pins the new subject', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email, { sub: 'first-subject' }));
			const first = await onlyGrant(id);
			await revokeGrant(db, { grantId: first.id, byStaffId: id });
			await reallowGrant(db, { grantId: first.id, byStaffId: id, role: 'approver' });

			await exchange(await assertion(email, { sub: 'second-subject' }));
			const live = (await grantsOf(id)).filter((row) => row.revokedAt === null);
			expect(live).toMatchObject([{ subject: 'second-subject' }]);
		});
	});

	describe('access_denied', () => {
		it('for an unknown email', async () => {
			expect(
				await refusal(exchange(await assertion(`nobody-${randomUUID()}@example.com`)))
			).toMatchObject({ code: 'access_denied' });
		});

		it('for two staff rows with the same email', async () => {
			const { email } = await person();
			await person({ email: email.toUpperCase() });
			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied'
			});
		});

		it('for a disabled person', async () => {
			const { id, email } = await person();
			await db.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, id));
			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied',
				description: 'person disabled'
			});
		});

		it('for a sign-in 8 days ago', async () => {
			const { email } = await person({ lastLoginAt: new Date(Date.now() - 8 * 86_400_000) });
			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied',
				description: 'sign in to the trust center to connect agents'
			});
		});

		it('for a person who never signed in', async () => {
			const { email } = await person({ lastLoginAt: null });
			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied',
				description: 'sign in to the trust center to connect agents'
			});
		});

		it('for a domain off AGENT_EMAIL_DOMAINS', async () => {
			const { id, email } = await person();
			expect(
				await refusal(exchange(await assertion(email), { emailDomains: ['matchory.example'] }))
			).toMatchObject({ code: 'access_denied' });
			// The list is lowercased by config; the address need not be.
			await exchange(await assertion(email.toUpperCase()), { emailDomains: ['example.com'] });
			await onlyGrant(id);
		});

		it('for every address when no domain is listed', async () => {
			const { id, email } = await person();
			expect(await refusal(exchange(await assertion(email), { emailDomains: [] }))).toMatchObject({
				code: 'access_denied',
				description: 'email domain is not allowed'
			});
			expect(await grantsOf(id)).toEqual([]);
		});

		it('and the refusal is logged without the email', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const email = `nobody-${randomUUID()}@example.com`;
			await refusal(exchange(await assertion(email)));

			expect(warn).toHaveBeenCalledTimes(1);
			const line = JSON.parse(warn.mock.calls[0]![0] as string);
			expect(line).toMatchObject({ level: 'warn', scope: 'oauth', issuer: ISS });
			expect(JSON.stringify(warn.mock.calls)).not.toContain(email.split('@')[0]);
		});
	});

	describe('the client must be Claude', () => {
		it('refuses another client_id before fetching anything', async () => {
			const { email } = await person();
			const { calls, clientFetch } = claudeDocument();
			const keySource = vi.fn(keys);
			const other = 'https://agent.example/oauth/client.json';
			expect(
				await refusal(
					exchange(await assertion(email, { client_id: other }), {
						clientIdUrl: other,
						clientFetch,
						keys: keySource
					})
				)
			).toMatchObject({ code: 'invalid_client' });
			expect(calls).toEqual([]);
			expect(keySource).not.toHaveBeenCalled();
		});

		it('fetches nothing for an untrusted issuer', async () => {
			const { email } = await person();
			const { calls, clientFetch } = claudeDocument();
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			expect(
				await refusal(exchange(await assertion(email, { iss: OTHER_ISS }), { clientFetch }))
			).toMatchObject({
				code: 'invalid_grant',
				description: 'assertion signature or claims are not valid'
			});
			expect(calls).toEqual([]);
			expect(JSON.parse(warn.mock.calls[0]![0] as string).issuer).toBe('untrusted');
		});

		it('names no issuer for an assertion over the length cap, even a trusted one', async () => {
			const { email } = await person();
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const long = await assertion(email, { pad: 'x'.repeat(MAX_ASSERTION_LENGTH) });
			expect(await refusal(exchange(long))).toMatchObject({
				code: 'invalid_grant',
				description: 'assertion is too long'
			});
			expect(JSON.parse(warn.mock.calls[0]![0] as string).issuer).toBe('untrusted');
		});

		it('says the same to the client when the issuer’s keys cannot be fetched', async () => {
			const { email } = await person();
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const unreachable = async () => {
				throw new OAuthError('invalid_grant', 'issuer keys could not be fetched');
			};
			expect(await refusal(exchange(await assertion(email), { keys: unreachable }))).toMatchObject({
				code: 'invalid_grant',
				description: 'assertion signature or claims are not valid'
			});
			// The log keeps the real reason.
			expect(JSON.parse(warn.mock.calls[0]![0] as string)).toMatchObject({
				issuer: ISS,
				message: 'issuer keys could not be fetched'
			});
		});

		it('names no issuer when the assertion is not a JWT', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			expect(await refusal(exchange('not-a-jwt'))).toMatchObject({ code: 'invalid_grant' });
			expect(JSON.parse(warn.mock.calls[0]![0] as string).issuer).toBe('untrusted');
		});

		it('keeps the warning short however long the claimed issuer is', async () => {
			const { email } = await person();
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			await refusal(exchange(await assertion(email, { iss: 'x'.repeat(10_000) })));
			expect((warn.mock.calls[0]![0] as string).length).toBeLessThan(500);
		});
	});

	describe('revocation sticks', () => {
		it('until the grant is allowed again', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email));
			const first = await onlyGrant(id);
			await revokeGrant(db, { grantId: first.id, byStaffId: id });

			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied',
				description: REVOKED_DESCRIPTION
			});
			// Nothing was spent or created by the refusal.
			await onlyGrant(id);

			await db
				.update(oauthGrant)
				.set({ reallowedAt: new Date() })
				.where(eq(oauthGrant.id, first.id));
			const tokens = await exchange(await assertion(email));
			const rows = await grantsOf(id);
			expect(rows).toHaveLength(2);
			const second = rows.find((row) => row.id !== first.id)!;
			expect(second.revokedAt).toBeNull();
			expect((await verifyAccessToken(db, tokens.access_token, MCP)).grantId).toBe(second.id);
			expect(await createdEvents([second.id])).toHaveLength(1);
		});

		it('when the revocation lands while the exchange is under way', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email));
			const grant = await onlyGrant(id);
			// Revoked after every check outside the transaction has passed, just
			// before the transaction starts.
			const revokingFirst = aroundTransaction(db, async (inner, run) => {
				await revokeGrant(inner, { grantId: grant.id, byStaffId: id });
				return inner.transaction((tx) => run(tx as unknown as Db));
			});

			expect(await refusal(exchange(await assertion(email), {}, revokingFirst))).toMatchObject({
				code: 'access_denied',
				description: REVOKED_DESCRIPTION
			});
			await onlyGrant(id);
		});

		it('when a SCIM deactivation lands while the exchange is under way', async () => {
			const { id, email } = await person();
			// No grant yet, so the deactivation has nothing to revoke: only the
			// exchange's own check can stop the grant it is about to create.
			const deactivatingFirst = aroundTransaction(db, async (inner, run) => {
				await inner.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, id));
				await revokeStaffGrants(inner, { staffId: id, reason: 'scim_deactivated' });
				return inner.transaction((tx) => run(tx as unknown as Db));
			});

			expect(await refusal(exchange(await assertion(email), {}, deactivatingFirst))).toMatchObject({
				code: 'access_denied',
				description: 'person disabled'
			});
			await db.update(staffUser).set({ disabledAt: null }).where(eq(staffUser.id, id));
			expect((await grantsOf(id)).filter((row) => row.revokedAt === null)).toEqual([]);
		});

		it('across trusted issuers', async () => {
			const { id, email } = await person();
			const both = { trustedIssuers: [ISS, OTHER_ISS] };
			await exchange(await assertion(email), both);
			await revokeGrant(db, { grantId: (await onlyGrant(id)).id, byStaffId: id });

			expect(
				await refusal(exchange(await assertion(email, { iss: OTHER_ISS }), both))
			).toMatchObject({
				code: 'access_denied',
				description: REVOKED_DESCRIPTION
			});
			await onlyGrant(id);
		});

		describe('per issuer, checked across issuers', () => {
			const both = { trustedIssuers: [ISS, OTHER_ISS] };
			/** A person with a live grant from ISS, then a newer one from OTHER_ISS. */
			async function connectedTwice() {
				const who = await person();
				await exchange(await assertion(who.email), both);
				await exchange(await assertion(who.email, { iss: OTHER_ISS }), both);
				const rows = await grantsOf(who.id);
				expect(rows).toHaveLength(2);
				return {
					...who,
					a: rows.find((row) => row.issuer === ISS)!,
					b: rows.find((row) => row.issuer === OTHER_ISS)!
				};
			}

			it('revoking the older issuer grant blocks every issuer', async () => {
				const { id, email, a } = await connectedTwice();
				await revokeGrant(db, { grantId: a.id, byStaffId: id });

				for (const iss of [ISS, OTHER_ISS]) {
					expect(await refusal(exchange(await assertion(email, { iss }), both))).toMatchObject({
						code: 'access_denied',
						description: REVOKED_DESCRIPTION
					});
				}
				expect(await grantsOf(id)).toHaveLength(2);
			});

			it('revoking the newest blocks the other issuer', async () => {
				const { id, email, b } = await connectedTwice();
				await revokeGrant(db, { grantId: b.id, byStaffId: id });

				expect(await refusal(exchange(await assertion(email), both))).toMatchObject({
					code: 'access_denied',
					description: REVOKED_DESCRIPTION
				});
			});

			it('a revoked grant with a newer live one of its issuer does not block', async () => {
				const { id, email, a } = await connectedTwice();
				await revokeGrant(db, { grantId: a.id, byStaffId: id });
				await db.update(oauthGrant).set({ reallowedAt: new Date() }).where(eq(oauthGrant.id, a.id));
				await exchange(await assertion(email), both);
				// Cleared again only to show that the newer live grant of its issuer is
				// what clears the older revocation, not the mark on it.
				await db.update(oauthGrant).set({ reallowedAt: null }).where(eq(oauthGrant.id, a.id));

				const tokens = await exchange(await assertion(email, { iss: OTHER_ISS }), both);
				expect((await verifyAccessToken(db, tokens.access_token, MCP)).grantId).not.toBe(a.id);
				expect(await grantsOf(id)).toHaveLength(3);
			});

			it('the grant listed as blocking is the one whose re-allowing lets an exchange through', async () => {
				// The older ISS grant is the one revoked, with a newer OTHER_ISS grant
				// live: the revocation blocks every issuer all the same.
				const { id, email, a, b } = await connectedTwice();
				await revokeGrant(db, { grantId: a.id, byStaffId: id });

				const blocked = (await listBlockedIssuerGrants(db, { staffId: id })).map((row) => row.id);
				expect(blocked).toEqual([a.id]);
				await refusal(exchange(await assertion(email, { iss: OTHER_ISS }), both));

				// Re-allowing a grant that is not listed changes nothing.
				expect(await reallowGrant(db, { grantId: b.id, byStaffId: id, role: 'approver' })).toBe(
					false
				);
				await refusal(exchange(await assertion(email), both));

				expect(
					await reallowGrant(db, { grantId: blocked[0]!, byStaffId: id, role: 'approver' })
				).toBe(true);
				expect(await listBlockedIssuerGrants(db, { staffId: id })).toEqual([]);
				await exchange(await assertion(email, { iss: OTHER_ISS }), both);
				await exchange(await assertion(email), both);
			});

			it('a disabled person’s blocking grant is not listed, and is again once re-enabled', async () => {
				const { id, a } = await connectedTwice();
				await revokeGrant(db, { grantId: a.id, byStaffId: id });
				expect((await listBlockedIssuerGrants(db, { staffId: id })).map((row) => row.id)).toEqual([
					a.id
				]);

				await db.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, id));
				expect(await listBlockedIssuerGrants(db, { staffId: id })).toEqual([]);

				await db.update(staffUser).set({ disabledAt: null }).where(eq(staffUser.id, id));
				expect((await listBlockedIssuerGrants(db, { staffId: id })).map((row) => row.id)).toEqual([
					a.id
				]);
			});

			// By an admin: a revocation by the person themselves locks their row
			// first (`revokeGrant`), so it waits for the exchange to commit instead.
			it('a revocation landing after the person is locked is seen', async () => {
				const { id, email, a } = await connectedTwice();
				const admin = await person({ role: 'admin' });
				const revokingMidway = afterJtiInsert(db, (inner) =>
					revokeGrant(inner, { grantId: a.id, byStaffId: admin.id })
				);

				expect(await refusal(exchange(await assertion(email), both, revokingMidway))).toMatchObject(
					{
						code: 'access_denied',
						description: REVOKED_DESCRIPTION
					}
				);
				const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, a.id));
				expect(row!.revokedAt).not.toBeNull();
				expect(await grantsOf(id)).toHaveLength(2);
			});

			// The foreign key on who revoked it locks the person's row; taken after
			// the grant's, it would close a cycle with the exchange, which holds the
			// person and then reads the grant.
			it('the person revoking their own grant mid-exchange waits, and does not deadlock', async () => {
				const { id, email, a } = await connectedTwice();
				let revoking: Promise<void> | undefined;
				const revokingMidway = afterJtiInsert(db, async (inner) => {
					revoking = revokeGrant(inner, { grantId: a.id, byStaffId: id });
					// Long enough for it to reach whatever lock it will wait on.
					await new Promise((resolve) => setTimeout(resolve, 200));
				});

				const tokens = await exchange(await assertion(email), both, revokingMidway);
				await revoking;
				const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, a.id));
				expect(row).toMatchObject({ revokedByStaffId: id });
				expect(row!.revokedAt).not.toBeNull();
				// Revoked after the exchange committed, which reused it: its token goes with it.
				expect(await refusal(verifyAccessToken(db, tokens.access_token, MCP))).toMatchObject({
					code: 'invalid_token',
					description: 'grant revoked'
				});
			});
		});

		it('when a refused sign-in commits between the exchange’s read and its lock', async () => {
			const { id, email } = await person();
			// No grant yet, so the refusal has nothing to revoke: only the exchange's
			// own check under the lock can stop the grant it is about to create.
			const refusingFirst = aroundTransaction(db, async (inner, run) => {
				await inner.transaction(async (tx) => {
					await tx
						.select({ id: staffUser.id })
						.from(staffUser)
						.where(eq(staffUser.id, id))
						.for('update');
					await tx.update(staffUser).set({ lastLoginAt: null }).where(eq(staffUser.id, id));
					await revokeStaffGrants(tx as unknown as Db, { staffId: id, reason: 'no_role' });
				});
				return inner.transaction((tx) => run(tx as unknown as Db));
			});

			expect(await refusal(exchange(await assertion(email), {}, refusingFirst))).toMatchObject({
				code: 'access_denied',
				description: 'sign in to the trust center to connect agents'
			});
			expect(await grantsOf(id)).toEqual([]);
		});

		describe('a stronger revoker stamps a grant already revoked', () => {
			it('an admin revoking after the owner: the owner can no longer allow it again', async () => {
				const { id, email } = await person();
				const admin = await person({ role: 'admin' });
				await exchange(await assertion(email));
				const grant = await onlyGrant(id);
				await revokeGrant(db, { grantId: grant.id, byStaffId: id });
				await revokeGrant(db, { grantId: grant.id, byStaffId: admin.id });

				expect(await onlyGrant(id)).toMatchObject({ revokedByStaffId: admin.id });
				expect(await reallowGrant(db, { grantId: grant.id, byStaffId: id, role: 'approver' })).toBe(
					false
				);
				expect(await refusal(exchange(await assertion(email)))).toMatchObject({
					code: 'access_denied',
					description: REVOKED_DESCRIPTION
				});
				// The admin's act changed who may lift it, so the log has it too.
				const revoked = await revokedEvents(grant.id);
				expect(revoked).toHaveLength(2);
				expect(revoked[1]).toMatchObject({
					actorType: 'staff',
					actorId: admin.id,
					meta: { clientHost: 'claude.ai', resource: MCP }
				});
			});

			it('SCIM revoking after the agent: the grant blocks', async () => {
				const { id, email } = await person();
				const tokens = await exchange(await assertion(email));
				const grant = await onlyGrant(id);
				await revokeByToken(db, tokens.access_token);
				await revokeGrant(db, { grantId: grant.id, byStaffId: null, reason: 'scim_deactivated' });

				expect(await onlyGrant(id)).toMatchObject({
					revokedByStaffId: null,
					revokedReason: 'scim_deactivated'
				});
				expect(await refusal(exchange(await assertion(email)))).toMatchObject({
					code: 'access_denied',
					description: REVOKED_DESCRIPTION
				});
			});

			it('the owner revoking after an admin changes nothing', async () => {
				const { id, email } = await person();
				const admin = await person({ role: 'admin' });
				await exchange(await assertion(email));
				const grant = await onlyGrant(id);
				await revokeGrant(db, { grantId: grant.id, byStaffId: admin.id });
				await revokeGrant(db, { grantId: grant.id, byStaffId: id });
				expect(await onlyGrant(id)).toMatchObject({ revokedByStaffId: admin.id });
			});

			it('a weaker or equal second revocation records nothing', async () => {
				const { id, email } = await person();
				const admin = await person({ role: 'admin' });
				await exchange(await assertion(email));
				const grant = await onlyGrant(id);
				await revokeGrant(db, { grantId: grant.id, byStaffId: id });
				await revokeGrant(db, { grantId: grant.id, byStaffId: id });
				expect(await revokedEvents(grant.id)).toHaveLength(1);
				await revokeGrant(db, { grantId: grant.id, byStaffId: admin.id });
				await revokeGrant(db, { grantId: grant.id, byStaffId: admin.id });
				await revokeGrant(db, { grantId: grant.id, byStaffId: id });
				expect(await revokedEvents(grant.id)).toHaveLength(2);
			});

			// Already admin-only: a later admin does not take over SCIM's record.
			it('an admin revoking after SCIM leaves the SCIM revocation as it was', async () => {
				const { id, email } = await person();
				const admin = await person({ role: 'admin' });
				await exchange(await assertion(email));
				const grant = await onlyGrant(id);
				await revokeGrant(db, { grantId: grant.id, byStaffId: null, reason: 'scim_deactivated' });
				await revokeGrant(db, { grantId: grant.id, byStaffId: admin.id });

				expect(await onlyGrant(id)).toMatchObject({
					revokedByStaffId: null,
					revokedReason: 'scim_deactivated'
				});
				expect(await revokedEvents(grant.id)).toHaveLength(1);
			});

			// The agent ended G1, Claude came back as another subject with G2, and
			// a stale tab then revoked G1 as an admin. G1 is not the newest grant,
			// so it blocks nothing and is not listed; it must not pin either, or
			// nothing on the page could lift the refusal.
			it('a stale admin revocation of an agent-ended grant does not lock the person out', async () => {
				const { id, email } = await person();
				const admin = await person({ role: 'admin' });
				const tokens = await exchange(await assertion(email, { sub: 'subject-one' }));
				const first = await onlyGrant(id);
				await revokeByToken(db, tokens.access_token);
				await exchange(await assertion(email, { sub: 'subject-two' }));
				await revokeGrant(db, { grantId: first.id, byStaffId: admin.id });
				expect(await listBlockedIssuerGrants(db, { staffId: id })).toEqual([]);

				const again = await exchange(await assertion(email, { sub: 'subject-two' }));
				expect((await verifyAccessToken(db, again.access_token, MCP)).grantId).not.toBe(first.id);
				await exchange(await assertion(email, { sub: 'subject-two', resource: API }));
			});
		});

		it('after a SCIM disable and re-enable', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email));
			await db.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, id));
			await revokeStaffGrants(db, { staffId: id, reason: 'scim_deactivated' });
			await db.update(staffUser).set({ disabledAt: null }).where(eq(staffUser.id, id));

			expect(await refusal(exchange(await assertion(email)))).toMatchObject({
				code: 'access_denied',
				description: REVOKED_DESCRIPTION
			});
		});

		it('across resources: revoking the /mcp grant refuses an /api/v2 exchange', async () => {
			const { id, email } = await person();
			await exchange(await assertion(email));
			await revokeGrant(db, { grantId: (await onlyGrant(id)).id, byStaffId: id });

			expect(await refusal(exchange(await assertion(email, { resource: API })))).toMatchObject({
				code: 'access_denied',
				description: REVOKED_DESCRIPTION
			});
			await onlyGrant(id);
		});

		describe('per (issuer, resource), checked across both', () => {
			/** A person with a live /mcp grant and a newer live /api/v2 grant, one issuer. */
			async function bothResources() {
				const who = await person();
				await exchange(await assertion(who.email));
				await exchange(await assertion(who.email, { resource: API }));
				const rows = await grantsOf(who.id);
				expect(rows).toHaveLength(2);
				return {
					...who,
					mcp: rows.find((row) => row.resource === MCP)!,
					api: rows.find((row) => row.resource === API)!
				};
			}

			it('revoking the older grant still blocks both', async () => {
				const { id, email, mcp } = await bothResources();
				await revokeGrant(db, { grantId: mcp.id, byStaffId: id });

				for (const resource of [MCP, API]) {
					expect(await refusal(exchange(await assertion(email, { resource })))).toMatchObject({
						code: 'access_denied',
						description: REVOKED_DESCRIPTION
					});
				}
				expect((await listBlockedIssuerGrants(db, { staffId: id })).map((r) => r.id)).toEqual([
					mcp.id
				]);
			});

			it('"Allow again" on the blocking grant lets both resources through', async () => {
				const { id, email, mcp, api } = await bothResources();
				await revokeGrant(db, { grantId: mcp.id, byStaffId: id });
				expect(await reallowGrant(db, { grantId: mcp.id, byStaffId: id, role: 'approver' })).toBe(
					true
				);

				const viaApi = await exchange(await assertion(email, { resource: API }));
				expect((await verifyAccessToken(db, viaApi.access_token, API)).grantId).toBe(api.id);
				const viaMcp = await exchange(await assertion(email));
				expect((await verifyAccessToken(db, viaMcp.access_token, MCP)).grantId).not.toBe(mcp.id);
			});
		});

		describe('an agent ending its own connection', () => {
			it('does not block, is not listed, and the next exchange makes a fresh grant', async () => {
				const { id, email } = await person();
				const tokens = await exchange(await assertion(email));
				const first = await onlyGrant(id);

				await revokeByToken(db, tokens.access_token);
				const [ended] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, first.id));
				expect(ended).toMatchObject({ revokedReason: 'agent', revokedByStaffId: null });
				expect(ended!.revokedAt).not.toBeNull();
				expect(await listBlockedIssuerGrants(db, { staffId: id })).toEqual([]);

				const again = await exchange(await assertion(email));
				const grantId = (await verifyAccessToken(db, again.access_token, MCP)).grantId;
				expect(grantId).not.toBe(first.id);
				expect(await grantsOf(id)).toHaveLength(2);
			});
		});
	});

	it('consent grant is independent', async () => {
		const { id, email } = await person();
		// Claude's client row, as the first exchange stores it.
		await exchange(await assertion(email, { resource: API }));
		const [client] = await db
			.select()
			.from(oauthClient)
			.where(eq(oauthClient.clientIdUrl, CLAUDE_CLIENT_ID));
		const consent = () =>
			createGrant(db, {
				staffId: id,
				clientId: client!.id,
				clientHost: client!.host,
				resource: MCP,
				consentedRole: 'approver'
			});

		const revokedConsent = await consent();
		const tokens = await exchange(await assertion(email));
		const issuerGrant = (await verifyAccessToken(db, tokens.access_token, MCP)).grantId;
		expect(issuerGrant).not.toBe(revokedConsent);

		// A revoked consent grant does not block the exchange ...
		await revokeGrant(db, { grantId: revokedConsent, byStaffId: id });
		const again = await exchange(await assertion(email));
		expect((await verifyAccessToken(db, again.access_token, MCP)).grantId).toBe(issuerGrant);

		// ... and revoking the issuer grant leaves a consent grant alone.
		const liveConsent = await consent();
		await revokeGrant(db, { grantId: issuerGrant, byStaffId: id });
		const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, liveConsent));
		expect(row!.revokedAt).toBeNull();
	});

	it('acts with the current role', async () => {
		const { id, email } = await person({ role: 'approver' });
		await exchange(await assertion(email));
		const grant = await onlyGrant(id);
		await db.update(staffUser).set({ role: 'admin' }).where(eq(staffUser.id, id));

		expect(lowerRole(grant.consentedRole as 'admin', 'admin')).toBe('admin');
		expect(lowerRole(grant.consentedRole as 'admin', 'approver')).toBe('approver');
	});

	it('sweep deletes only jtis expired more than five minutes ago', async () => {
		const now = new Date();
		const expired = `expired-${randomUUID()}`;
		// Expired by this replica's clock, but another's may run behind: kept.
		const recent = `recent-${randomUUID()}`;
		const live = `live-${randomUUID()}`;
		await db.insert(oauthAssertionJti).values([
			{ issuer: SWEEP_ISS, jti: expired, expiresAt: new Date(now.getTime() - 6 * 60_000) },
			{ issuer: SWEEP_ISS, jti: recent, expiresAt: new Date(now.getTime() - 4 * 60_000) },
			{ issuer: SWEEP_ISS, jti: live, expiresAt: new Date(now.getTime() + 60_000) }
		]);
		await sweepOAuthTokens(db, now);

		const left = await db
			.select({ jti: oauthAssertionJti.jti })
			.from(oauthAssertionJti)
			.where(eq(oauthAssertionJti.issuer, SWEEP_ISS));
		expect(left.map((row) => row.jti).sort()).toEqual([live, recent].sort());
	});
});
