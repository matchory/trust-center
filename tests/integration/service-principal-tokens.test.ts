import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scope } from '../../src/lib/scopes';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	oauthClient,
	oauthGrant,
	oauthToken,
	rateLimit,
	scimSecret,
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalToken
} from '../../src/lib/server/db/schema';
import { OAuthError } from '../../src/lib/server/oauth/errors';
import { createGrant } from '../../src/lib/server/oauth/grants';
import {
	issueAccessToken,
	revokeByToken,
	sweepOAuthTokens
} from '../../src/lib/server/oauth/tokens';
import { recordAgentTokenRefusal, verifyAgentToken } from '../../src/lib/server/http/agent-auth';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import { createScimSecret, resolveScimSecret } from '../../src/lib/server/scim/secret';
import {
	addSecretCredential,
	createPrincipal,
	revokeCredential,
	setPrincipalDisabled
} from '../../src/lib/server/service-principals/store';
import { grantedScopes, issuePrincipalToken } from '../../src/lib/server/service-principals/tokens';
import { seedStaff } from '../setup/fixtures';

const BASE = 'https://trust.example.com';
const API = `${BASE}/api/v2`;
const MCP = `${BASE}/mcp`;

let db: Db;
let close: () => Promise<void>;
let staff: string;
const principals: string[] = [];
let grant: { clientId: string; grantId: string } | null = null;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	staff = await seedStaff(db);
});

afterAll(async () => {
	if (principals.length > 0) {
		await db
			.delete(servicePrincipalToken)
			.where(inArray(servicePrincipalToken.principalId, principals));
		await db
			.delete(servicePrincipalCredential)
			.where(inArray(servicePrincipalCredential.principalId, principals));
		await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, principals));
		await db.delete(rateLimit).where(
			inArray(
				rateLimit.key,
				principals.map((id) => rateLimitKey('sp-refusal:access', id))
			)
		);
	}
	if (grant) {
		await db.delete(oauthToken).where(eq(oauthToken.grantId, grant.grantId));
		await db.delete(oauthGrant).where(eq(oauthGrant.id, grant.grantId));
		await db.delete(oauthClient).where(eq(oauthClient.id, grant.clientId));
	}
	await close();
});

async function principal(scopes: Scope[] = ['content:read', 'content:write']) {
	const { id } = await createPrincipal(db, {
		name: 'CRM sync',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staff
	});
	principals.push(id);
	return id;
}

async function added(principalId: string, kind: 'secret' | 'bearer') {
	const result = await addSecretCredential(db, {
		principalId,
		kind,
		expiresAt: null,
		byStaffId: staff
	});
	if (typeof result !== 'object' || result === null) throw new Error('secret not added');
	return result;
}

async function credential(principalId: string) {
	return (await added(principalId, 'secret')).credentialId;
}

async function issue(
	principalId: string,
	credentialId: string,
	opts: { scopes?: Scope[]; resource?: string; now?: Date } = {}
) {
	const issued = await issuePrincipalToken(db, {
		principalId,
		credentialId,
		scopes: opts.scopes ?? ['content:read', 'content:write'],
		resource: opts.resource ?? API,
		now: opts.now ?? new Date(),
		caller: { ip: '203.0.113.20', ua: 'test' }
	});
	return issued.access_token;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof OAuthError) return `${error.code}: ${error.description}`;
		throw error;
	}
	throw new Error('accepted');
}

describe('issuing', () => {
	it('issues a tct_ token for fifteen minutes with its scopes, and records it', async () => {
		const p = await principal();
		const c = await credential(p);
		const issued = await issuePrincipalToken(db, {
			principalId: p,
			credentialId: c,
			scopes: ['content:read', 'content:write'],
			resource: API,
			now: new Date(),
			caller: { ip: '203.0.113.20', ua: 'test' }
		});
		expect(issued.access_token).toMatch(/^tct_[A-Za-z0-9_-]{43}$/);
		expect(issued).toMatchObject({
			token_type: 'Bearer',
			expires_in: 900,
			scope: 'content:read content:write'
		});
		expect(issued).not.toHaveProperty('refresh_token');

		const [event] = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.subjectId, p), eq(auditEvent.action, 'service_principal.token_issued'))
			);
		expect(event).toMatchObject({
			actorType: 'service',
			actorId: p,
			actorCredentialId: c,
			subjectType: 'service_principal',
			ip: '203.0.113.20',
			meta: { scopes: ['content:read', 'content:write'] }
		});
	});

	it('refuses a principal disabled since it authenticated, and a credential revoked since', async () => {
		const p = await principal();
		const c = await credential(p);
		await setPrincipalDisabled(db, { id: p, disabled: true, byStaffId: staff });
		expect(await refusal(issue(p, c))).toMatch(/^invalid_client/);

		const q = await principal();
		const d = await credential(q);
		await revokeCredential(db, { principalId: q, credentialId: d, byStaffId: staff });
		expect(await refusal(issue(q, d))).toMatch(/^invalid_client/);
		const rows = await db
			.select()
			.from(servicePrincipalToken)
			.where(inArray(servicePrincipalToken.principalId, [p, q]));
		expect(rows).toEqual([]);
	});

	it('refuses a scope the principal no longer holds', async () => {
		const p = await principal(['content:read']);
		const c = await credential(p);
		expect(await refusal(issue(p, c, { scopes: ['content:write'] }))).toMatch(/^invalid_scope/);
	});
});

describe('grantedScopes', () => {
	const held: Scope[] = ['content:read', 'content:write'];

	it('is every held scope when none is asked for', () => {
		expect(grantedScopes(null, held)).toEqual(['content:read', 'content:write']);
	});

	it('is the scopes asked for, once each', () => {
		expect(grantedScopes('content:write content:read content:write', held)).toEqual([
			'content:read',
			'content:write'
		]);
	});

	it('refuses a scope not held, one that does not exist, none at all, and a principal holding none', () => {
		const code = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				return (error as OAuthError).code;
			}
			return 'granted';
		};
		expect(code(() => grantedScopes('content:publish', held))).toBe('invalid_scope');
		expect(code(() => grantedScopes('content:read settings:write', held))).toBe('invalid_scope');
		expect(code(() => grantedScopes(' ', held))).toBe('invalid_scope');
		expect(code(() => grantedScopes(null, []))).toBe('invalid_scope');
	});
});

describe('verifyAgentToken', () => {
	it('verifies a principal token as the service kind with its scopes', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c);
		expect(await verifyAgentToken(db, token, API)).toEqual({
			kind: 'service',
			principalId: p,
			credentialId: c,
			scopes: ['content:read', 'content:write']
		});
		const [row] = await db
			.select({ lastUsedAt: servicePrincipal.lastUsedAt })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, p));
		expect(row!.lastUsedAt).not.toBeNull();
	});

	it('refuses a token at a resource it was not issued for, both ways', async () => {
		const p = await principal();
		const c = await credential(p);
		const forApi = await issue(p, c);
		const forMcp = await issue(p, c, { resource: MCP });
		expect(await refusal(verifyAgentToken(db, forApi, MCP))).toMatch(/^invalid_token/);
		expect(await refusal(verifyAgentToken(db, forMcp, API))).toMatch(/^invalid_token/);
	});

	it('refuses an expired token and an unknown one', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c, { now: new Date(Date.now() - 16 * 60_000) });
		expect(await refusal(verifyAgentToken(db, token, API))).toBe(
			'invalid_token: access token expired'
		);
		expect(await refusal(verifyAgentToken(db, `tct_${randomUUID()}`, API))).toMatch(
			/^invalid_token/
		);
	});

	it('refuses the tokens of a revoked credential while the other credential’s still verify', async () => {
		const p = await principal();
		const old = await credential(p);
		const next = await credential(p);
		const oldToken = await issue(p, old);
		const nextToken = await issue(p, next);
		await revokeCredential(db, { principalId: p, credentialId: old, byStaffId: staff });

		expect(await refusal(verifyAgentToken(db, oldToken, API))).toBe(
			'invalid_token: credential revoked'
		);
		expect(await verifyAgentToken(db, nextToken, API)).toMatchObject({
			kind: 'service',
			credentialId: next
		});
	});

	it('refuses the tokens of a disabled principal', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c);
		await setPrincipalDisabled(db, { id: p, disabled: true, byStaffId: staff });
		expect(await refusal(verifyAgentToken(db, token, API))).toBe(
			'invalid_token: principal disabled'
		);
	});

	it('refuses a credential that has expired since the token was issued', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c);
		await db
			.update(servicePrincipalCredential)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(servicePrincipalCredential.id, c));
		expect(await refusal(verifyAgentToken(db, token, API))).toBe(
			'invalid_token: credential expired'
		);
	});

	it('carries no scope the principal has since lost', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c);
		await db
			.update(servicePrincipal)
			.set({ scopes: ['content:read'] })
			.where(eq(servicePrincipal.id, p));
		expect(await verifyAgentToken(db, token, API)).toMatchObject({ scopes: ['content:read'] });
	});

	it('still resolves a grant’s tca_ token as the grant kind', async () => {
		const [client] = await db
			.insert(oauthClient)
			.values({
				clientIdUrl: `https://agent.example/oauth/client.json?${randomUUID()}`,
				host: 'agent.example',
				metadata: {},
				fetchedAt: new Date(),
				cacheUntil: new Date()
			})
			.returning();
		const grantId = await createGrant(db, {
			staffId: staff,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: MCP,
			consentedRole: 'contributor'
		});
		grant = { clientId: client!.id, grantId };
		const { access_token } = await issueAccessToken(db, grantId, new Date());
		expect(access_token).toMatch(/^tca_/);
		expect(await verifyAgentToken(db, access_token, MCP)).toEqual({
			kind: 'grant',
			staffId: staff,
			grantId,
			clientHost: 'agent.example',
			consentedRole: 'contributor'
		});
	});
});

describe('revokeByToken', () => {
	it('ends that token alone, and records it', async () => {
		const p = await principal();
		const c = await credential(p);
		const revoked = await issue(p, c);
		const kept = await issue(p, c);
		await revokeByToken(db, revoked, { ip: '203.0.113.21' });

		expect(await refusal(verifyAgentToken(db, revoked, API))).toMatch(/^invalid_token/);
		expect(await verifyAgentToken(db, kept, API)).toMatchObject({ credentialId: c });
		const [live] = await db
			.select({ revokedAt: servicePrincipalCredential.revokedAt })
			.from(servicePrincipalCredential)
			.where(eq(servicePrincipalCredential.id, c));
		expect(live!.revokedAt).toBeNull();

		const events = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.subjectId, p), eq(auditEvent.action, 'service_principal.token_revoked'))
			);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorType: 'service',
			actorId: p,
			actorCredentialId: c,
			ip: '203.0.113.21'
		});

		await revokeByToken(db, revoked);
		const again = await db
			.select()
			.from(auditEvent)
			.where(
				and(eq(auditEvent.subjectId, p), eq(auditEvent.action, 'service_principal.token_revoked'))
			);
		expect(again).toHaveLength(1);
	});

	const credentialRevocations = (principalId: string) =>
		db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.subjectId, principalId),
					eq(auditEvent.action, 'service_principal.credential_revoked')
				)
			);

	it('ends a static secret itself, and records it once', async () => {
		const p = await principal();
		const revoked = await added(p, 'bearer');
		const kept = await added(p, 'bearer');
		expect(await verifyAgentToken(db, revoked.secret, API)).toMatchObject({ principalId: p });

		await revokeByToken(db, revoked.secret, { ip: '203.0.113.23', ua: 'test' });

		expect(await refusal(verifyAgentToken(db, revoked.secret, API))).toBe(
			'invalid_token: credential revoked'
		);
		expect(await verifyAgentToken(db, kept.secret, API)).toMatchObject({
			credentialId: kept.credentialId
		});

		await revokeByToken(db, revoked.secret);
		expect(await credentialRevocations(p)).toMatchObject([
			{
				actorType: 'service',
				actorId: p,
				actorCredentialId: revoked.credentialId,
				subjectType: 'service_principal',
				ip: '203.0.113.23',
				ua: 'test',
				meta: { credentialId: revoked.credentialId }
			}
		]);
	});

	it('ends the static secret of a disabled client, which enabling it would revive', async () => {
		const p = await principal();
		const { secret } = await added(p, 'bearer');
		await setPrincipalDisabled(db, { id: p, disabled: true, byStaffId: staff });
		await revokeByToken(db, secret);
		await setPrincipalDisabled(db, { id: p, disabled: false, byStaffId: staff });

		expect(await refusal(verifyAgentToken(db, secret, API))).toBe(
			'invalid_token: credential revoked'
		);
	});

	it('refuses a client secret and a SCIM secret, and leaves both working', async () => {
		const p = await principal();
		const client = await added(p, 'secret');
		expect(await refusal(revokeByToken(db, client.secret))).toMatch(/^unsupported_token_type/);
		expect(await credentialRevocations(p)).toEqual([]);

		const scim = await createScimSecret(db, { staffId: staff });
		if (scim === 'limit') throw new Error('another file left two live SCIM secrets');
		try {
			expect(await refusal(revokeByToken(db, scim.secret))).toMatch(/^unsupported_token_type/);
			expect(await resolveScimSecret(db, scim.secret)).toEqual({ id: scim.id });
		} finally {
			await db.delete(scimSecret).where(eq(scimSecret.id, scim.id));
		}
	});
});

describe('recordAgentTokenRefusal', () => {
	async function refusals(principalId: string) {
		return db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.subjectId, principalId),
					eq(auditEvent.action, 'service_principal.access_token_refused')
				)
			);
	}

	it('records a refused principal token, five an hour, and never an expired one', async () => {
		const p = await principal();
		const c = await credential(p);
		const token = await issue(p, c);
		await setPrincipalDisabled(db, { id: p, disabled: true, byStaffId: staff });
		for (let i = 0; i < 7; i++) {
			const cause = await verifyAgentToken(db, token, API).then(
				() => {
					throw new Error('verified');
				},
				(error: OAuthError) => error
			);
			await recordAgentTokenRefusal(db, {
				token,
				cause,
				caller: { ip: '203.0.113.22' }
			});
		}
		const rows = await refusals(p);
		expect(rows).toHaveLength(5);
		expect(rows[0]).toMatchObject({
			actorType: 'system',
			subjectType: 'service_principal',
			meta: { reason: 'principal_disabled' }
		});

		const q = await principal();
		const d = await credential(q);
		const expired = await issue(q, d, { now: new Date(Date.now() - 16 * 60_000) });
		await recordAgentTokenRefusal(db, {
			token: expired,
			cause: new OAuthError('invalid_token', 'access token expired')
		});
		expect(await refusals(q)).toEqual([]);
	});
});

describe('the sweep', () => {
	it('removes a lapsed principal token and keeps a live one', async () => {
		const p = await principal();
		const c = await credential(p);
		const lapsed = await issue(p, c, { now: new Date(Date.now() - 16 * 60_000) });
		const live = await issue(p, c);
		await sweepOAuthTokens(db);

		const rows = await db
			.select({ id: servicePrincipalToken.id })
			.from(servicePrincipalToken)
			.where(eq(servicePrincipalToken.principalId, p));
		expect(rows).toHaveLength(1);
		expect(await refusal(verifyAgentToken(db, lapsed, API))).toBe(
			'invalid_token: unknown access token'
		);
		expect(await verifyAgentToken(db, live, API)).toMatchObject({ kind: 'service' });
	});
});
