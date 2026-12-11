import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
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
import { createGrant, revokeGrant } from '../../src/lib/server/oauth/grants';
import {
	exchangeCode,
	issueCode,
	refresh,
	verifyAccessToken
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
		resource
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
			staffId: context.staffId,
			grantId: context.grantId,
			clientHost: 'agent.example'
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

		// Somebody replays the old one: whoever holds it, the grant is no longer safe.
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
});
