import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthClient,
	oauthGrant,
	oauthToken,
	pendingAction,
	staffUser
} from '../../src/lib/server/db/schema';
import { createPendingAction } from '../../src/lib/server/ops/pending';
import { approveAuthorization, ConnectionBlocked } from '../../src/lib/server/oauth/authorize';
import {
	createGrant,
	listBlockedGrants,
	reallowGrant,
	revokeGrant
} from '../../src/lib/server/oauth/grants';
import {
	exchangeCode,
	issueCode,
	refresh,
	REFRESH_REUSE_GRACE_MS,
	sweepOAuthTokens,
	verifyAccessToken,
	type TokenSet
} from '../../src/lib/server/oauth/tokens';
import { seedStaff } from '../setup/fixtures';

/**
 * Codes and tokens for an agent acting as its person (operations spec
 * §Identity and OAuth): PKCE-bound single-use codes, fifteen-minute access
 * tokens, rotating refresh tokens whose reuse ends the grant, and a refresh
 * window tied to the person's last sign-in.
 */
let db: Db;
let close: () => Promise<void>;
const staff: string[] = [];
const clients: string[] = [];
const grants: string[] = [];

const MCP = 'https://trust.example.com/mcp';
const API = 'https://trust.example.com/api/v2';
const CLIENT_URL = 'https://agent.example/oauth/client.json';
const REDIRECT = 'http://127.0.0.1:53682/callback';

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	// The refresh window's default comes from config.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	({ db, close } = createDb(url));
});

afterAll(async () => {
	if (grants.length > 0) {
		await db.delete(oauthToken).where(inArray(oauthToken.grantId, grants));
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, grants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, grants));
	}
	if (clients.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.id, clients));
	if (staff.length > 0) await db.delete(staffUser).where(inArray(staffUser.id, staff));
	await close();
});

const verifier = () => randomBytes(32).toString('base64url');
const challenge = (value: string) => createHash('sha256').update(value).digest('base64url');

async function setup(resource = MCP) {
	const staffId = await seedStaff(db);
	staff.push(staffId);
	await db.update(staffUser).set({ lastLoginAt: new Date() }).where(eq(staffUser.id, staffId));
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: `${CLIENT_URL}?${randomUUID()}`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clients.push(client!.id);
	const grantId = await createGrant(db, {
		staffId,
		clientId: client!.id,
		clientHost: 'agent.example',
		resource,
		consentedRole: 'admin'
	});
	grants.push(grantId);
	return { staffId, grantId, clientIdUrl: client!.clientIdUrl, resource };
}

async function tokensFor(context: Awaited<ReturnType<typeof setup>>) {
	const codeVerifier = verifier();
	const code = await issueCode(db, {
		grantId: context.grantId,
		codeChallenge: challenge(codeVerifier),
		redirectUri: REDIRECT
	});
	return exchangeCode(db, {
		code,
		codeVerifier,
		redirectUri: REDIRECT,
		clientIdUrl: context.clientIdUrl,
		resource: context.resource
	});
}

async function refusal(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error as { code: string };
	}
	throw new Error('expected a refusal');
}

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** Backdates a spent token's `used_at`, by the database's clock as `spend` writes it. */
async function spentAgo(token: string, ms: number) {
	await db
		.update(oauthToken)
		.set({ usedAt: sql`now() - make_interval(secs => ${ms / 1000})` })
		.where(eq(oauthToken.tokenHash, hashOf(token)));
}

const reissuedEvents = (grantId: string) =>
	db
		.select()
		.from(auditEvent)
		.where(
			and(eq(auditEvent.action, 'oauth_grant.refresh_reissued'), eq(auditEvent.subjectId, grantId))
		);

async function grantRow(id: string) {
	const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, id));
	return row!;
}

/**
 * `db`, with every insert into `table` failing: a fault part-way through a
 * write, inside a transaction or out of one.
 */
function failingInsertsInto(table: unknown): Db {
	const wrap = <T extends object>(target: T): T =>
		new Proxy(target, {
			get(inner, property) {
				const real = inner as unknown as Db;
				if (property === 'insert') {
					return (into: Parameters<Db['insert']>[0]) => {
						if (into === table) throw new Error('injected fault');
						return real.insert(into);
					};
				}
				if (property === 'transaction') {
					return (run: (tx: unknown) => unknown) =>
						real.transaction((tx) => run(wrap(tx)) as Promise<unknown>);
				}
				const value = Reflect.get(inner, property, inner);
				return typeof value === 'function' ? value.bind(inner) : value;
			}
		});
	return wrap(db);
}

describe('writes that must not stop half-way', () => {
	// The code was spent in one statement and the tokens written in the next: a
	// fault between them left a client with a burnt code and nothing for it,
	// and its retry, a second presentation of the code, ended the grant.
	it('a code exchange that fails keeps the code, and the retry succeeds', async () => {
		const context = await setup();
		const codeVerifier = verifier();
		const code = await issueCode(db, {
			grantId: context.grantId,
			codeChallenge: challenge(codeVerifier),
			redirectUri: REDIRECT
		});
		const input = {
			code,
			codeVerifier,
			redirectUri: REDIRECT,
			clientIdUrl: context.clientIdUrl,
			resource: context.resource
		};

		await expect(exchangeCode(failingInsertsInto(oauthToken), input)).rejects.toThrow(
			'injected fault'
		);

		expect(await exchangeCode(db, input)).toMatchObject({ token_type: 'Bearer' });
		const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, context.grantId));
		expect(grant!.revokedAt).toBeNull();
	});

	it('a refresh that fails keeps the refresh token, and the retry succeeds', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		const input = {
			refreshToken: tokens.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: context.resource
		};

		await expect(refresh(failingInsertsInto(oauthToken), input)).rejects.toThrow('injected fault');

		expect(await refresh(db, input)).toMatchObject({ token_type: 'Bearer' });
		const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, context.grantId));
		expect(grant!.revokedAt).toBeNull();
	});

	// The log is the record of who ended a connection: a grant revoked with no
	// event is the one outcome it exists to rule out.
	it('a revocation whose event cannot be written revokes nothing', async () => {
		const context = await setup();
		const pendingId = await createPendingAction(db, {
			grantId: context.grantId,
			operation: 'controls.update',
			input: {},
			description: 'Publish a control'
		});

		await expect(
			revokeGrant(failingInsertsInto(auditEvent), {
				grantId: context.grantId,
				byStaffId: context.staffId
			})
		).rejects.toThrow('injected fault');

		const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, context.grantId));
		expect(grant!.revokedAt).toBeNull();
		const [pending] = await db.select().from(pendingAction).where(eq(pendingAction.id, pendingId));
		expect(pending!.decidedAt).toBeNull();

		// And it can still be revoked, with its event.
		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });
		const [after] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, context.grantId));
		expect(after!.revokedAt).not.toBeNull();
	});
});

describe('authorization codes', () => {
	it('code exchange with the right verifier issues a token set', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);

		expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 900 });
		expect(tokens.access_token).toMatch(/^tca_/);
		expect(tokens.refresh_token).toMatch(/^tcr_/);
		expect(await verifyAccessToken(db, tokens.access_token, MCP)).toEqual({
			kind: 'grant',
			staffId: context.staffId,
			grantId: context.grantId,
			clientHost: 'agent.example',
			consentedRole: 'admin'
		});
	});

	it('stores only digests of what it issues', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		const rows = await db
			.select({ hash: oauthToken.tokenHash })
			.from(oauthToken)
			.where(eq(oauthToken.grantId, context.grantId));
		const hashes = rows.map((row) => row.hash);
		expect(hashes).not.toContain(tokens.access_token);
		expect(hashes).toContain(createHash('sha256').update(tokens.access_token).digest('hex'));
	});

	it('wrong verifier, reused code, expired code, other redirect_uri, other resource are invalid_grant', async () => {
		const context = await setup();
		const fresh = async () => {
			const codeVerifier = verifier();
			const code = await issueCode(db, {
				grantId: context.grantId,
				codeChallenge: challenge(codeVerifier),
				redirectUri: REDIRECT
			});
			return { code, codeVerifier };
		};
		const exchange = (input: Record<string, string>) =>
			exchangeCode(db, {
				redirectUri: REDIRECT,
				clientIdUrl: context.clientIdUrl,
				resource: MCP,
				...input
			} as Parameters<typeof exchangeCode>[1]);

		const wrongVerifier = await fresh();
		expect(
			await refusal(exchange({ code: wrongVerifier.code, codeVerifier: verifier() }))
		).toMatchObject({ code: 'invalid_grant' });

		const otherRedirect = await fresh();
		expect(
			await refusal(exchange({ ...otherRedirect, redirectUri: 'http://127.0.0.1:1/other' }))
		).toMatchObject({ code: 'invalid_grant' });

		const otherResource = await fresh();
		expect(await refusal(exchange({ ...otherResource, resource: API }))).toMatchObject({
			code: 'invalid_grant'
		});

		const otherClient = await fresh();
		expect(
			await refusal(exchange({ ...otherClient, clientIdUrl: 'https://evil.example/c.json' }))
		).toMatchObject({ code: 'invalid_grant' });

		const expired = await fresh();
		await db
			.update(oauthToken)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(oauthToken.tokenHash, createHash('sha256').update(expired.code).digest('hex')));
		expect(await refusal(exchange(expired))).toMatchObject({ code: 'invalid_grant' });

		const reused = await fresh();
		await exchange(reused);
		expect(await refusal(exchange(reused))).toMatchObject({ code: 'invalid_grant' });
	});
});

describe('refresh tokens', () => {
	it('refresh rotates', async () => {
		const context = await setup();
		const first = await tokensFor(context);

		const second = await refresh(db, {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		});

		expect(second.refresh_token).not.toBe(first.refresh_token);
		expect(second.access_token).not.toBe(first.access_token);
		expect(await verifyAccessToken(db, second.access_token, MCP)).toMatchObject({
			grantId: context.grantId
		});
	});

	it('reusing a rotated refresh token revokes the grant', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const second = await refresh(db, {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		});

		// Somebody replays the old one after the grace period: whoever holds it,
		// the grant is no longer safe.
		await spentAgo(first.refresh_token, REFRESH_REUSE_GRACE_MS + 1000);
		expect(
			await refusal(
				refresh(db, {
					refreshToken: first.refresh_token,
					clientIdUrl: context.clientIdUrl,
					resource: MCP
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
		expect(await refusal(verifyAccessToken(db, second.access_token, MCP))).toMatchObject({
			code: 'invalid_token'
		});
	});

	// Two tool calls finding the access token expired together refresh at once
	// with the same token; the second must not read as a replay.
	it('two refreshes in parallel with one token both succeed and keep the grant', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const input = {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		};

		const [a, b] = await Promise.all([refresh(db, input), refresh(db, input)]);

		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
		for (const set of [a, b]) {
			expect(await verifyAccessToken(db, set.access_token, MCP)).toMatchObject({
				grantId: context.grantId
			});
		}
	});

	// The grace period is one extra set per token, not a tap that pours sets for
	// ten seconds: of several re-presentations at once, exactly one wins.
	it('replays inside the grace period at once yield exactly one new set', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const input = {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		};
		await refresh(db, input);

		const results = await Promise.allSettled(Array.from({ length: 5 }, () => refresh(db, input)));

		const issued = results.filter((result) => result.status === 'fulfilled');
		const refused = results.filter((result) => result.status === 'rejected');
		expect(issued).toHaveLength(1);
		expect(refused).toHaveLength(4);
		for (const result of refused) {
			expect((result as PromiseRejectedResult).reason).toMatchObject({ code: 'invalid_grant' });
		}
		// Refused, not revoked: a burst from one client is not a theft.
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
		// One event for the one extra set; the refusals issued nothing to record.
		expect(await reissuedEvents(context.grantId)).toHaveLength(1);
	});

	// The extra set may have gone to a thief, and until both sets have been
	// renewed nothing else says so: the audit row must arrive with the set and
	// only with it.
	it('the extra set inside the grace period is audited, once, as the system', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const input = {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		};

		await refresh(db, input);
		expect(await reissuedEvents(context.grantId)).toHaveLength(0);

		await refresh(db, input);
		const events = await reissuedEvents(context.grantId);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorType: 'system',
			actorId: null,
			subjectType: 'oauth_grant',
			meta: { clientHost: 'agent.example' }
		});

		expect(await refusal(refresh(db, input))).toMatchObject({ code: 'invalid_grant' });
		expect(await reissuedEvents(context.grantId)).toHaveLength(1);
	});

	// Both sides of the comparison are the database's clock, so an application
	// clock that disagrees changes nothing.
	it("the grace period is measured by the database clock, not the caller's", async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const input = {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		};
		await refresh(db, input);

		// Spent just now by the database: inside the window, though the caller
		// believes a minute has passed.
		const later = new Date(Date.now() + 60_000);
		expect((await refresh(db, { ...input, now: later })).access_token).toMatch(/^tca_/);
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();

		// Spent past the window by the database: a replay, though the caller
		// believes it is a second after the rotation.
		const second = await tokensFor(context);
		await refresh(db, { ...input, refreshToken: second.refresh_token });
		const [row] = await db
			.update(oauthToken)
			.set({ usedAt: sql`now() - interval '11 seconds'` })
			.where(eq(oauthToken.tokenHash, hashOf(second.refresh_token)))
			.returning({ usedAt: oauthToken.usedAt });
		expect(
			await refusal(
				refresh(db, {
					...input,
					refreshToken: second.refresh_token,
					now: new Date(row!.usedAt!.getTime() + 1000)
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});

	/**
	 * A refresh token presented twice inside the grace period, as a thief and
	 * the real client would, or one client racing itself: the two sets it was
	 * issued, and a way to renew with either.
	 */
	async function twoSets() {
		const context = await setup();
		const first = await tokensFor(context);
		const renew = (refreshToken: string) =>
			refresh(db, { refreshToken, clientIdUrl: context.clientIdUrl, resource: MCP });
		const a = await renew(first.refresh_token);
		const b = await renew(first.refresh_token);
		return { context, renew, a, b };
	}

	const revocations = (grantId: string) =>
		db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'oauth_grant.revoked'), eq(auditEvent.subjectId, grantId)));

	// The extra set may have gone to a thief. Neither party presents the spent
	// token again, so reuse of it is never seen; what gives them away is that
	// both sets are renewed, where one client keeps one and drops the other.
	it.each([
		['the first set, then the second', (sets: { a: TokenSet; b: TokenSet }) => [sets.a, sets.b]],
		['the second set, then the first', (sets: { a: TokenSet; b: TokenSet }) => [sets.b, sets.a]]
	])('both sets of a twice-used token being renewed ends the grant: %s', async (_name, order) => {
		const { context, renew, a, b } = await twoSets();
		const [early, late] = order({ a, b }) as [TokenSet, TokenSet];

		// Whoever renews first is alone so far, and is served.
		const continued = await renew(early.refresh_token);
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();

		// The other set renewed as well: two parties hold the grant.
		expect(await refusal(renew(late.refresh_token))).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
		expect(await revocations(context.grantId)).toMatchObject([
			{ actorType: 'system', meta: { reason: 'refresh_reused' } }
		]);
		for (const set of [continued, early, late]) {
			expect(await refusal(verifyAccessToken(db, set.access_token, MCP))).toMatchObject({
				code: 'invalid_token'
			});
		}
	});

	// However far the first party has rotated by the time the second renews.
	// The sibling is found through the token both sets were issued from, not by
	// comparing live tokens.
	it('a set renewed many times over is still caught when the other set is renewed', async () => {
		const { context, renew, a, b } = await twoSets();
		let current = a;
		for (let i = 0; i < 4; i++) current = await renew(current.refresh_token);
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();

		expect(await refusal(renew(b.refresh_token))).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});

	// Both sets renewed in the same instant: neither sees the other's spend
	// committed, so each locks the token they were issued from before looking.
	it('both sets renewed at once still end the grant', async () => {
		for (let round = 0; round < 5; round++) {
			const { context, renew, a, b } = await twoSets();

			const results = await Promise.allSettled([renew(a.refresh_token), renew(b.refresh_token)]);

			expect(results.filter((result) => result.status === 'fulfilled').length).toBeLessThan(2);
			expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
			expect(await revocations(context.grantId)).toHaveLength(1);
		}
	});

	// One client racing itself is handed two sets, keeps one and never presents
	// the other. It must go on renewing for good, racing itself again or not.
	it('a client that keeps one of its two sets renews indefinitely', async () => {
		const { context, renew, a, b } = await twoSets();
		let current = b;
		for (let i = 0; i < 6; i++) {
			const [one, other] = await Promise.all([
				renew(current.refresh_token),
				renew(current.refresh_token)
			]);
			current = i % 2 === 0 ? one : other;
		}
		current = await renew(current.refresh_token);

		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
		expect(await verifyAccessToken(db, current.access_token, MCP)).toMatchObject({
			grantId: context.grantId
		});
		// The set it dropped at the start was never presented, and still is not.
		const [dropped] = await db
			.select({ usedAt: oauthToken.usedAt })
			.from(oauthToken)
			.where(eq(oauthToken.tokenHash, hashOf(a.refresh_token)));
		expect(dropped).toEqual({ usedAt: null });
	});

	// The token is read, found inside the grace period, and its second set
	// claimed a moment later. If the period ended in between, the claim fails,
	// and that presentation is what it would have been had it been read a
	// moment later: a replay.
	it('a replay that crosses the end of the grace period while it is handled ends the grant', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const input = {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		};
		await refresh(db, input);
		// The period ends after the read, before the transaction that claims.
		const slow = new Proxy(db, {
			get(inner, property) {
				if (property === 'transaction') {
					return async (run: Parameters<Db['transaction']>[0]) => {
						await spentAgo(first.refresh_token, REFRESH_REUSE_GRACE_MS + 1000);
						return inner.transaction(run);
					};
				}
				const value = Reflect.get(inner, property, inner);
				return typeof value === 'function' ? value.bind(inner) : value;
			}
		});

		expect(await refusal(refresh(slow, input))).toMatchObject({ code: 'invalid_grant' });

		expect(await reissuedEvents(context.grantId)).toHaveLength(0);
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});

	it('refresh refused after sign-in window', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		await db
			.update(staffUser)
			.set({ lastLoginAt: new Date(Date.now() - 8 * 86_400_000) })
			.where(eq(staffUser.id, context.staffId));

		expect(
			await refusal(
				refresh(db, {
					refreshToken: tokens.refresh_token,
					clientIdUrl: context.clientIdUrl,
					resource: MCP,
					agentSignInMaxAgeDays: 7
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
	});

	// The person reconnects with one sign-in (spec §Identity and OAuth): a
	// refusal must leave the token usable, or the retry reads as a replay and
	// ends the grant.
	it('a refresh refused for the sign-in window works again after signing in', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		await db
			.update(staffUser)
			.set({ lastLoginAt: new Date(Date.now() - 8 * 86_400_000) })
			.where(eq(staffUser.id, context.staffId));
		const input = {
			refreshToken: tokens.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP,
			agentSignInMaxAgeDays: 7
		};
		expect(await refusal(refresh(db, input))).toMatchObject({ code: 'invalid_grant' });

		await db
			.update(staffUser)
			.set({ lastLoginAt: new Date() })
			.where(eq(staffUser.id, context.staffId));

		expect((await refresh(db, input)).access_token).toMatch(/^tca_/);
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
	});

	it('a refresh sent for another client or resource does not spend the real one', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);

		expect(
			await refusal(
				refresh(db, {
					refreshToken: tokens.refresh_token,
					clientIdUrl: 'https://evil.example/c.json',
					resource: MCP
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
		expect(
			await refusal(
				refresh(db, {
					refreshToken: tokens.refresh_token,
					clientIdUrl: context.clientIdUrl,
					resource: API
				})
			)
		).toMatchObject({ code: 'invalid_grant' });

		const rotated = await refresh(db, {
			refreshToken: tokens.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		});
		expect(rotated.refresh_token).toMatch(/^tcr_/);
		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
	});

	it('refresh refused for a disabled person', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		await db
			.update(staffUser)
			.set({ disabledAt: new Date() })
			.where(eq(staffUser.id, context.staffId));

		expect(
			await refusal(
				refresh(db, {
					refreshToken: tokens.refresh_token,
					clientIdUrl: context.clientIdUrl,
					resource: MCP
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
	});
});

describe('access tokens', () => {
	it('access token expires after 15 minutes', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);

		const later = new Date(Date.now() + 15 * 60_000 + 1000);
		expect(
			await refusal(verifyAccessToken(db, tokens.access_token, MCP, { now: later }))
		).toMatchObject({ code: 'invalid_token' });
	});

	it("revoked grant's access token is refused", async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });

		expect(await refusal(verifyAccessToken(db, tokens.access_token, MCP))).toMatchObject({
			code: 'invalid_token'
		});
	});

	it('token for /api/v2 is refused at /mcp', async () => {
		const context = await setup(API);
		const tokens = await tokensFor(context);

		expect(await refusal(verifyAccessToken(db, tokens.access_token, MCP))).toMatchObject({
			code: 'invalid_token'
		});
	});

	it('an unknown token is refused', async () => {
		expect(await refusal(verifyAccessToken(db, 'tca_nothing', MCP))).toMatchObject({
			code: 'invalid_token'
		});
	});
});

describe('grants', () => {
	it('createGrant audits oauth_grant.created as the person', async () => {
		const context = await setup();
		const [event] = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.action, 'oauth_grant.created'), eq(auditEvent.subjectId, context.grantId))
			);
		expect(event).toMatchObject({
			actorType: 'staff',
			actorId: context.staffId,
			meta: { clientHost: 'agent.example', resource: MCP }
		});
	});

	it('revoking audits once, rejects pending actions, and is idempotent', async () => {
		const context = await setup();
		const pendingId = await createPendingAction(db, {
			grantId: context.grantId,
			operation: 'controls.update',
			input: {},
			description: 'Publish a control'
		});

		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });
		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });

		const events = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.action, 'oauth_grant.revoked'), eq(auditEvent.subjectId, context.grantId))
			);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorId: context.staffId,
			meta: { clientHost: 'agent.example', resource: MCP }
		});
		const [pending] = await db.select().from(pendingAction).where(eq(pendingAction.id, pendingId));
		expect(pending).toMatchObject({ outcome: 'rejected' });
	});

	/** An issuer grant of the context's person, as an exchange would have made it. */
	async function issuerGrant(
		context: Awaited<ReturnType<typeof setup>>,
		issuer: string,
		createdAt = new Date()
	) {
		const [row] = await db
			.insert(oauthGrant)
			.values({
				staffUserId: context.staffId,
				clientId: (await db.select().from(oauthGrant).where(eq(oauthGrant.id, context.grantId)))[0]!
					.clientId,
				clientHost: 'agent.example',
				resource: MCP,
				consentedRole: 'admin',
				issuer,
				createdAt
			})
			.returning({ id: oauthGrant.id });
		grants.push(row!.id);
		return row!.id;
	}

	const reallowedEvents = (grantId: string) =>
		db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.action, 'oauth_grant.reallowed'), eq(auditEvent.subjectId, grantId))
			);

	it('reallowGrant sets reallowed_at once and records oauth_grant.reallowed once', async () => {
		const context = await setup();
		const id = await issuerGrant(context, 'https://identity.anthropic.com/issuers/a');
		await revokeGrant(db, { grantId: id, byStaffId: context.staffId });

		expect(
			await reallowGrant(db, { grantId: id, byStaffId: context.staffId, role: 'approver' })
		).toBe(true);
		expect(
			await reallowGrant(db, { grantId: id, byStaffId: context.staffId, role: 'approver' })
		).toBe(false);

		const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, id));
		expect(row!.reallowedAt).not.toBeNull();
		const events = await reallowedEvents(id);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorType: 'staff',
			actorId: context.staffId,
			meta: { clientHost: 'agent.example', resource: MCP }
		});
	});

	it('reallowGrant refuses a live grant and a consent grant', async () => {
		const context = await setup();
		const live = await issuerGrant(context, 'https://identity.anthropic.com/issuers/a');
		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });

		expect(
			await reallowGrant(db, { grantId: live, byStaffId: context.staffId, role: 'approver' })
		).toBe(false);
		expect(
			await reallowGrant(db, {
				grantId: context.grantId,
				byStaffId: context.staffId,
				role: 'approver'
			})
		).toBe(false);
		expect(await reallowedEvents(live)).toEqual([]);
		expect(await reallowedEvents(context.grantId)).toEqual([]);
	});

	it('revokeGrant records who revoked and why', async () => {
		const context = await setup();
		const issuer = 'https://identity.anthropic.com/issuers/a';
		const byPerson = await issuerGrant(context, issuer);
		await revokeGrant(db, { grantId: byPerson, byStaffId: context.staffId });
		const bySystem = await issuerGrant(context, issuer);
		await revokeGrant(db, { grantId: bySystem, byStaffId: null, reason: 'scim_deactivated' });
		const byAgent = await issuerGrant(context, issuer);
		await revokeGrant(db, { grantId: byAgent, byStaffId: context.staffId, throughAgent: {} });

		expect(await grantRow(byPerson)).toMatchObject({
			revokedByStaffId: context.staffId,
			revokedReason: null
		});
		expect(await grantRow(bySystem)).toMatchObject({
			revokedByStaffId: null,
			revokedReason: 'scim_deactivated'
		});
		expect(await grantRow(byAgent)).toMatchObject({
			revokedByStaffId: null,
			revokedReason: 'agent'
		});
	});

	describe('who may allow a grant again', () => {
		async function revokedBy(byStaffId: string | null) {
			const context = await setup();
			const id = await issuerGrant(context, 'https://identity.anthropic.com/issuers/a');
			await revokeGrant(db, { grantId: id, byStaffId, reason: byStaffId ? undefined : 'no_role' });
			return { ...context, id };
		}

		it('not an approver, for a revocation by somebody else', async () => {
			const admin = await seedStaff(db);
			staff.push(admin);
			const context = await revokedBy(admin);

			expect(
				await reallowGrant(db, {
					grantId: context.id,
					byStaffId: context.staffId,
					role: 'approver'
				})
			).toBe(false);
			expect((await grantRow(context.id)).reallowedAt).toBeNull();
			expect(await reallowedEvents(context.id)).toEqual([]);
		});

		it('not an approver, for a revocation by the system', async () => {
			const context = await revokedBy(null);
			expect(
				await reallowGrant(db, {
					grantId: context.id,
					byStaffId: context.staffId,
					role: 'approver'
				})
			).toBe(false);
			expect(await reallowedEvents(context.id)).toEqual([]);
		});

		it('an approver, for their own revocation', async () => {
			const context = await setup();
			const id = await issuerGrant(context, 'https://identity.anthropic.com/issuers/a');
			await revokeGrant(db, { grantId: id, byStaffId: context.staffId });
			expect(
				await reallowGrant(db, { grantId: id, byStaffId: context.staffId, role: 'approver' })
			).toBe(true);
		});

		it('an admin, for any revocation', async () => {
			const admin = await seedStaff(db);
			staff.push(admin);
			for (const by of [null, (await setup()).staffId]) {
				const context = await revokedBy(by);
				expect(
					await reallowGrant(db, { grantId: context.id, byStaffId: admin, role: 'admin' })
				).toBe(true);
				expect(await reallowedEvents(context.id)).toHaveLength(1);
			}
		});
	});

	it('listBlockedGrants lists only the blocking one', async () => {
		const context = await setup();
		const issuer = 'https://identity.anthropic.com/issuers/a';
		const older = await issuerGrant(context, issuer, new Date(Date.now() - 60_000));
		await revokeGrant(db, { grantId: older, byStaffId: context.staffId });
		const newer = await issuerGrant(context, issuer);

		const listed = async () =>
			(await listBlockedGrants(db, { staffId: context.staffId })).map((row) => row.id);
		expect(await listed()).toEqual([]);

		await revokeGrant(db, { grantId: newer, byStaffId: context.staffId });
		expect(await listed()).toEqual([newer]);
		const [row] = await listBlockedGrants(db, { staffId: context.staffId });
		expect(row).toMatchObject({
			staffUserId: context.staffId,
			clientHost: 'agent.example',
			resource: MCP,
			issuer
		});

		await reallowGrant(db, { grantId: newer, byStaffId: context.staffId, role: 'approver' });
		expect(await listed()).toEqual([]);
	});
});

describe('sweeping tokens', () => {
	const DAY = 86_400_000;
	const exists = async (token: string) =>
		(
			await db
				.select()
				.from(oauthToken)
				.where(eq(oauthToken.tokenHash, hashOf(token)))
		).length > 0;
	const expire = (token: string, at: Date) =>
		db
			.update(oauthToken)
			.set({ expiresAt: at })
			.where(eq(oauthToken.tokenHash, hashOf(token)));

	it('deletes expired tokens nobody spent, and keeps spent ones of a live grant', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		const second = await refresh(db, {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		});
		const unspent = await tokensFor(context);
		await expire(first.access_token, new Date(Date.now() - 1000));
		await expire(unspent.refresh_token, new Date(Date.now() - 1000));

		await sweepOAuthTokens(db);

		expect(await exists(first.access_token)).toBe(false);
		expect(await exists(unspent.refresh_token)).toBe(false);
		expect(await exists(first.refresh_token)).toBe(true);
		expect(await exists(second.access_token)).toBe(true);
		expect(await exists(second.refresh_token)).toBe(true);
	});

	// A chain rotated from a stolen token renews itself every 30 days, so it
	// outlives any fixed retention. The real client's old spent token must
	// still end the grant however long ago it lapsed.
	it('a spent refresh token of a live grant survives the sweep however old, and its replay still revokes', async () => {
		const context = await setup();
		const first = await tokensFor(context);
		await refresh(db, {
			refreshToken: first.refresh_token,
			clientIdUrl: context.clientIdUrl,
			resource: MCP
		});
		await expire(first.refresh_token, new Date(Date.now() - 400 * DAY));
		await spentAgo(first.refresh_token, 430 * DAY);

		await sweepOAuthTokens(db);

		expect(await exists(first.refresh_token)).toBe(true);
		expect(
			await refusal(
				refresh(db, {
					refreshToken: first.refresh_token,
					clientIdUrl: context.clientIdUrl,
					resource: MCP
				})
			)
		).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});

	/** A refresh token presented twice inside the grace period, and its two sets. */
	async function twoSets() {
		const context = await setup();
		const first = await tokensFor(context);
		const renew = (refreshToken: string) =>
			refresh(db, { refreshToken, clientIdUrl: context.clientIdUrl, resource: MCP });
		const a = await renew(first.refresh_token);
		const b = await renew(first.refresh_token);
		return { context, renew, a, b };
	}

	// The other party may renew only after 30 idle days, with a token that has
	// lapsed. Its row is what says two sets were issued and one was used, so
	// the sweep keeps it, and presenting it ends the grant as a live one would.
	it('keeps a lapsed set whose twin was renewed, and presenting it ends the grant', async () => {
		const { context, renew, a, b } = await twoSets();
		await renew(a.refresh_token);
		await expire(b.refresh_token, new Date(Date.now() - 1000));

		await sweepOAuthTokens(db);

		expect(await exists(b.refresh_token)).toBe(true);
		expect(await refusal(renew(b.refresh_token))).toMatchObject({ code: 'invalid_grant' });
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});

	// The set one client dropped lapses and is kept the same way. Nobody
	// presents it, so it must never count against the set in use.
	it('a dropped set that lapsed never ends the grant of the set in use', async () => {
		const { context, renew, a, b } = await twoSets();
		let current = await renew(a.refresh_token);
		await expire(b.refresh_token, new Date(Date.now() - 1000));

		await sweepOAuthTokens(db);
		for (let i = 0; i < 3; i++) current = await renew(current.refresh_token);
		await sweepOAuthTokens(db);

		expect((await grantRow(context.grantId)).revokedAt).toBeNull();
		expect(await verifyAccessToken(db, current.access_token, MCP)).toMatchObject({
			grantId: context.grantId
		});
	});

	// Two sets nobody renewed: while one could still be, the other's row is
	// kept for it to be compared with; once both have lapsed there is nothing
	// either could give away, and both go.
	it('deletes two lapsed sets of one token only once neither can be renewed', async () => {
		const { a, b } = await twoSets();
		await expire(b.refresh_token, new Date(Date.now() - 1000));

		await sweepOAuthTokens(db);
		expect(await exists(b.refresh_token)).toBe(true);

		await expire(a.refresh_token, new Date(Date.now() - 1000));
		await sweepOAuthTokens(db);
		expect(await exists(a.refresh_token)).toBe(false);
		expect(await exists(b.refresh_token)).toBe(false);
	});

	it('deletes every token of a revoked grant, and keeps the grant', async () => {
		const context = await setup();
		const tokens = await tokensFor(context);
		await revokeGrant(db, { grantId: context.grantId, byStaffId: context.staffId });

		await sweepOAuthTokens(db);

		expect(await exists(tokens.access_token)).toBe(false);
		expect(await exists(tokens.refresh_token)).toBe(false);
		expect((await grantRow(context.grantId)).revokedAt).not.toBeNull();
	});
});

describe('consent', () => {
	/** A person and a client with no grant yet, and the request the consent page shows. */
	async function consentRequest() {
		const staffId = await seedStaff(db);
		staff.push(staffId);
		const [client] = await db
			.insert(oauthClient)
			.values({
				clientIdUrl: `${CLIENT_URL}?${randomUUID()}`,
				host: 'agent.example',
				metadata: {},
				fetchedAt: new Date(),
				cacheUntil: new Date()
			})
			.returning();
		clients.push(client!.id);
		const request = (codeVerifier: string) => ({
			client: {
				id: client!.id,
				clientIdUrl: client!.clientIdUrl,
				host: 'agent.example',
				name: null,
				homepage: null,
				redirectUris: [REDIRECT]
			},
			redirectUri: REDIRECT,
			codeChallenge: challenge(codeVerifier),
			state: null,
			resource: MCP
		});
		const grantsOf = async () => {
			const rows = await db
				.select({ id: oauthGrant.id })
				.from(oauthGrant)
				.where(eq(oauthGrant.clientId, client!.id));
			grants.push(...rows.map((row) => row.id).filter((id) => !grants.includes(id)));
			return rows;
		};
		return { staffId, request, grantsOf, clientId: client!.id, clientIdUrl: client!.clientIdUrl };
	}

	it('a consent form submitted twice creates one grant, and each code works', async () => {
		const { staffId, request, grantsOf, clientIdUrl } = await consentRequest();
		const codeVerifier = verifier();

		// Both at once, as a double click sends them, then once more.
		const codes = await Promise.all([
			approveAuthorization(db, request(codeVerifier), { staffId, role: 'approver' }),
			approveAuthorization(db, request(codeVerifier), { staffId, role: 'approver' })
		]);
		codes.push(
			await approveAuthorization(db, request(codeVerifier), { staffId, role: 'approver' })
		);

		const rows = await grantsOf();
		expect(rows).toHaveLength(1);
		const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, rows[0]!.id));
		expect(grant!.consentedRole).toBe('approver');
		const created = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.action, 'oauth_grant.created'), eq(auditEvent.subjectId, rows[0]!.id))
			);
		expect(created).toHaveLength(1);
		// Each submission answered with its own code, and each exchanges: a code
		// for the same grant is not a reused code, so none of them ends it.
		for (const code of codes) {
			const tokens = await exchangeCode(db, {
				code: code!,
				codeVerifier,
				redirectUri: REDIRECT,
				clientIdUrl
			});
			expect(await verifyAccessToken(db, tokens.access_token, MCP)).toMatchObject({
				grantId: rows[0]!.id
			});
		}
		expect((await grantRow(rows[0]!.id)).revokedAt).toBeNull();
	});

	it('a consent approved for a person disabled since the page was read creates nothing', async () => {
		const { staffId, request, grantsOf } = await consentRequest();
		await db.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, staffId));

		// The approval locks the row and reads it, so a deactivation that won the
		// race leaves nobody to lend an agent to.
		expect(
			await approveAuthorization(db, request(verifier()), { staffId, role: 'approver' })
		).toBeNull();
		expect(await grantsOf()).toHaveLength(0);
		await db.update(staffUser).set({ disabledAt: null }).where(eq(staffUser.id, staffId));
	});

	// The consent token is not single-use and a spent code row is kept for the
	// grant's life, so the same form can be posted again long after. That is a
	// new consent: it must not hand out a code on the old grant with no event.
	it('the same form submitted again after its code lapsed is a new grant, with its event', async () => {
		const { staffId, request, grantsOf } = await consentRequest();
		const codeVerifier = verifier();
		const first = await approveAuthorization(db, request(codeVerifier), {
			staffId,
			role: 'approver'
		});
		const lapse = (ms: number) =>
			db
				.update(oauthToken)
				.set({ expiresAt: new Date(Date.now() + ms) })
				.where(eq(oauthToken.tokenHash, hashOf(first!)));

		// About to lapse, but not yet: still the same consent.
		await lapse(5000);
		await approveAuthorization(db, request(codeVerifier), { staffId, role: 'approver' });
		expect(await grantsOf()).toHaveLength(1);

		// Every code of that consent lapsed: a consent of its own.
		await db
			.update(oauthToken)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(
				inArray(
					oauthToken.grantId,
					(await grantsOf()).map((row) => row.id)
				)
			);
		await approveAuthorization(db, request(codeVerifier), { staffId, role: 'approver' });

		const rows = await grantsOf();
		expect(rows).toHaveLength(2);
		const created = await db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.action, 'oauth_grant.created'),
					inArray(
						auditEvent.subjectId,
						rows.map((row) => row.id)
					)
				)
			);
		expect(created).toHaveLength(2);
	});

	it('another request from the same client is another grant', async () => {
		const { staffId, request, grantsOf } = await consentRequest();

		await approveAuthorization(db, request(verifier()), { staffId, role: 'approver' });
		await approveAuthorization(db, request(verifier()), { staffId, role: 'approver' });

		expect(await grantsOf()).toHaveLength(2);
	});

	/**
	 * A revocation that says the person should not be connected, an admin's,
	 * SCIM's or a refused sign-in's, is not the person's to overrule
	 * (`mayReallow`), so consent is refused for that client until it is
	 * allowed again. The person's own, the agent's and the server's on a
	 * replayed token say nothing of the kind, and consent goes ahead.
	 */
	describe('after a revocation', () => {
		async function consentedThenRevoked(
			revoke: (grantId: string, staffId: string) => Promise<void>
		) {
			const context = await consentRequest();
			await approveAuthorization(db, context.request(verifier()), {
				staffId: context.staffId,
				role: 'approver'
			});
			const [grant] = await context.grantsOf();
			await revoke(grant!.id, context.staffId);
			return { ...context, grantId: grant!.id };
		}

		const admin = async () => {
			const id = await seedStaff(db);
			staff.push(id);
			return id;
		};

		const blocking: [string, (grantId: string) => Promise<void>][] = [
			['an admin', async (grantId) => revokeGrant(db, { grantId, byStaffId: await admin() })],
			[
				'SCIM',
				(grantId) => revokeGrant(db, { grantId, byStaffId: null, reason: 'scim_deactivated' })
			],
			[
				'a refused sign-in',
				(grantId) => revokeGrant(db, { grantId, byStaffId: null, reason: 'no_role' })
			]
		];
		for (const [who, revoke] of blocking) {
			it(`refuses consent for that client after ${who} ended a consented grant`, async () => {
				const { staffId, request, grantsOf, grantId } = await consentedThenRevoked(revoke);

				await expect(
					approveAuthorization(db, request(verifier()), { staffId, role: 'approver' })
				).rejects.toBeInstanceOf(ConnectionBlocked);
				expect(await grantsOf()).toHaveLength(1);
				expect((await listBlockedGrants(db, { staffId })).map((row) => row.id)).toEqual([grantId]);
			});
		}

		const notBlocking: [string, (grantId: string, staffId: string) => Promise<void>][] = [
			['the person', (grantId, staffId) => revokeGrant(db, { grantId, byStaffId: staffId })],
			[
				'the agent',
				(grantId, staffId) => revokeGrant(db, { grantId, byStaffId: staffId, throughAgent: {} })
			],
			[
				'the server on a replayed token',
				(grantId) => revokeGrant(db, { grantId, byStaffId: null, reason: 'refresh_reused' })
			]
		];
		for (const [who, revoke] of notBlocking) {
			it(`lets the person consent again after ${who} ended a consented grant`, async () => {
				const { staffId, request, grantsOf } = await consentedThenRevoked(revoke);

				expect(
					await approveAuthorization(db, request(verifier()), { staffId, role: 'approver' })
				).toEqual(expect.any(String));
				expect(await grantsOf()).toHaveLength(2);
				expect(await listBlockedGrants(db, { staffId })).toEqual([]);
			});
		}

		it('an admin lifts the block with Allow again, and consent goes ahead', async () => {
			const by = await admin();
			const { staffId, request, grantsOf, grantId } = await consentedThenRevoked((id) =>
				revokeGrant(db, { grantId: id, byStaffId: by })
			);

			expect(await reallowGrant(db, { grantId, byStaffId: staffId, role: 'approver' })).toBe(false);
			expect(await reallowGrant(db, { grantId, byStaffId: by, role: 'admin' })).toBe(true);

			expect(
				await approveAuthorization(db, request(verifier()), { staffId, role: 'approver' })
			).toEqual(expect.any(String));
			expect(await grantsOf()).toHaveLength(2);
		});

		it('a revoked auto-connected grant refuses consent for the same client', async () => {
			const { staffId, request, grantsOf, clientId } = await consentRequest();
			const [issued] = await db
				.insert(oauthGrant)
				.values({
					staffUserId: staffId,
					clientId,
					clientHost: 'agent.example',
					resource: API,
					consentedRole: 'admin',
					issuer: 'https://identity.anthropic.com/issuers/consent'
				})
				.returning({ id: oauthGrant.id });
			grants.push(issued!.id);
			await revokeGrant(db, { grantId: issued!.id, byStaffId: await admin() });

			await expect(
				approveAuthorization(db, request(verifier()), { staffId, role: 'approver' })
			).rejects.toBeInstanceOf(ConnectionBlocked);
			expect(await grantsOf()).toHaveLength(1);
		});
	});
});
