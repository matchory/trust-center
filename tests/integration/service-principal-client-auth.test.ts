import { randomUUID } from 'node:crypto';
import { count, eq, inArray } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	oauthAssertionJti,
	rateLimit,
	servicePrincipal,
	servicePrincipalCredential
} from '../../src/lib/server/db/schema';
import { OAuthError } from '../../src/lib/server/oauth/errors';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import {
	authenticateClient,
	CLIENT_ASSERTION_TYPE,
	type ClientAuthInput
} from '../../src/lib/server/service-principals/client-auth';
import { parsePublicJwk } from '../../src/lib/server/service-principals/keys';
import {
	addKeyCredential,
	addSecretCredential,
	createPrincipal,
	revokeCredential,
	setPrincipalDisabled
} from '../../src/lib/server/service-principals/store';
import { seedStaff } from '../setup/fixtures';

const ISSUER = 'https://trust.example';

let db: Db;
let close: () => Promise<void>;
let staff: string;
const principals: string[] = [];
const clientIds: string[] = [];
const ips: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	staff = await seedStaff(db);
});

afterAll(async () => {
	if (principals.length > 0) {
		await db
			.delete(servicePrincipalCredential)
			.where(inArray(servicePrincipalCredential.principalId, principals));
		await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, principals));
	}
	const keys = [
		...clientIds.map((id) => rateLimitKey('sp-auth:client', id)),
		...ips.map((ip) => rateLimitKey('sp-auth:ip', ip))
	];
	if (keys.length > 0) await db.delete(rateLimit).where(inArray(rateLimit.key, keys));
	if (clientIds.length > 0) {
		await db.delete(oauthAssertionJti).where(inArray(oauthAssertionJti.issuer, clientIds));
	}
	await close();
});

async function principal() {
	const { id, clientId } = await createPrincipal(db, {
		name: 'CRM sync',
		description: '',
		scopes: ['content:read', 'content:write'],
		labelIds: [],
		byStaffId: staff
	});
	principals.push(id);
	clientIds.push(clientId);

	return { id, clientId };
}

async function withSecret() {
	const p = await principal();
	const added = await addSecretCredential(db, {
		principalId: p.id,
		expiresAt: null,
		byStaffId: staff
	});
	if (typeof added !== 'object' || added === null) throw new Error('secret not added');

	return { ...p, ...added };
}

type Alg = 'ES256' | 'RS256' | 'EdDSA';

async function keyFor(principalId: string, alg: Alg = 'ES256') {
	const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
	const parsed = await parsePublicJwk(JSON.stringify(await exportJWK(publicKey)));
	if (!parsed) throw new Error('public key not accepted');
	const added = await addKeyCredential(db, {
		principalId,
		jwk: parsed.jwk,
		alg: parsed.alg,
		expiresAt: null,
		byStaffId: staff
	});
	if (typeof added !== 'object' || added === null) throw new Error('key not added');

	return { privateKey, alg, credentialId: added.credentialId };
}

async function withKey(alg: Alg = 'ES256') {
	const p = await principal();

	return { ...p, ...(await keyFor(p.id, alg)) };
}

function sign(
	key: { privateKey: CryptoKey | Uint8Array; alg: string },
	clientId: string,
	overrides: Record<string, unknown> = {}
) {
	const now = Math.floor(Date.now() / 1000);

	return new SignJWT({
		iss: clientId,
		sub: clientId,
		aud: ISSUER,
		jti: randomUUID(),
		iat: now,
		exp: now + 120,
		...overrides
	})
		.setProtectedHeader({ alg: key.alg })
		.sign(key.privateKey);
}

const none: ClientAuthInput = {
	authorization: null,
	clientId: null,
	clientSecret: null,
	clientAssertionType: null,
	clientAssertion: null
};

const basic = (id: string, secret: string) =>
	'Basic ' +
	Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');

const assertionInput = (assertion: string, clientId: string | null = null): ClientAuthInput => ({
	...none,
	clientId,
	clientAssertionType: CLIENT_ASSERTION_TYPE,
	clientAssertion: assertion
});

/**
 * A case that names no address gets one of its own per call, so it counts only
 * against its client: with none, it would spend the bucket every request with
 * no address shares.
 */
function ownAddress(): string {
	const ip = `192.0.2.1-${randomUUID()}`;
	ips.push(ip);
	return ip;
}

const auth = (input: ClientAuthInput) =>
	authenticateClient(db, 'ip' in input ? input : { ...input, ip: ownAddress() }, {
		issuer: ISSUER
	});

async function refusal(input: ClientAuthInput): Promise<string> {
	try {
		await auth(input);
	} catch (error) {
		if (error instanceof OAuthError) return error.code;
		throw error;
	}
	throw new Error('authenticated');
}

async function jtiRows(clientId: string) {
	const [row] = await db
		.select({ n: count() })
		.from(oauthAssertionJti)
		.where(eq(oauthAssertionJti.issuer, clientId));

	return row!.n;
}

describe('client secret', () => {
	it('authenticates by Basic and by body, returning the credential', async () => {
		const p = await withSecret();

		const viaBasic = await auth({ ...none, authorization: basic(p.clientId, p.secret) });
		expect(viaBasic).toEqual({
			principalId: p.id,
			clientId: p.clientId,
			credentialId: p.credentialId,
			scopes: ['content:read', 'content:write']
		});

		const viaBody = await auth({ ...none, clientId: p.clientId, clientSecret: p.secret });
		expect(viaBody.credentialId).toBe(p.credentialId);
	});

	it('refuses two methods at once, and none, as invalid_request', async () => {
		const p = await withSecret();
		expect(
			await refusal({
				...none,
				authorization: basic(p.clientId, p.secret),
				clientId: p.clientId,
				clientSecret: p.secret
			})
		).toBe('invalid_request');
		expect(await refusal(none)).toBe('invalid_request');
	});

	it('refuses a secret together with an assertion as invalid_request', async () => {
		const p = await withSecret();
		expect(
			await refusal({
				...none,
				clientId: p.clientId,
				clientSecret: p.secret,
				clientAssertionType: CLIENT_ASSERTION_TYPE,
				clientAssertion: 'x.y.z'
			})
		).toBe('invalid_request');
	});

	it('refuses a wrong secret, a trailing space and an unknown client', async () => {
		const p = await withSecret();
		expect(await refusal({ ...none, clientId: p.clientId, clientSecret: p.secret + 'x' })).toBe(
			'invalid_client'
		);
		expect(await refusal({ ...none, clientId: p.clientId, clientSecret: p.secret + ' ' })).toBe(
			'invalid_client'
		);
		expect(await refusal({ ...none, authorization: basic(p.clientId, ` ${p.secret}`) })).toBe(
			'invalid_client'
		);
		const unknown = `tcp_${randomUUID()}`;
		clientIds.push(unknown);
		expect(await refusal({ ...none, clientId: unknown, clientSecret: p.secret })).toBe(
			'invalid_client'
		);
	});

	it('refuses a disabled principal, a revoked and an expired credential', async () => {
		const disabled = await withSecret();
		await setPrincipalDisabled(db, { id: disabled.id, disabled: true, byStaffId: staff });
		expect(
			await refusal({ ...none, clientId: disabled.clientId, clientSecret: disabled.secret })
		).toBe('invalid_client');

		const revoked = await withSecret();
		await revokeCredential(db, {
			principalId: revoked.id,
			credentialId: revoked.credentialId,
			byStaffId: staff
		});
		expect(
			await refusal({ ...none, clientId: revoked.clientId, clientSecret: revoked.secret })
		).toBe('invalid_client');

		const expired = await withSecret();
		await db
			.update(servicePrincipalCredential)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(servicePrincipalCredential.id, expired.credentialId));
		expect(
			await refusal({ ...none, clientId: expired.clientId, clientSecret: expired.secret })
		).toBe('invalid_client');
	});

	it('refuses a key credential presented as a secret', async () => {
		const p = await withKey();
		expect(await refusal({ ...none, clientId: p.clientId, clientSecret: 'anything' })).toBe(
			'invalid_client'
		);
	});

	it('refuses a Basic client id that differs from the body client_id', async () => {
		const p = await withSecret();
		const other = await withSecret();
		expect(
			await refusal({
				...none,
				authorization: basic(p.clientId, p.secret),
				clientId: other.clientId
			})
		).toBe('invalid_client');
	});
});

describe('private_key_jwt', () => {
	it.each(['ES256', 'RS256', 'EdDSA'] as const)('authenticates a %s assertion', async (alg) => {
		const p = await withKey(alg);
		const result = await auth(assertionInput(await sign(p, p.clientId)));
		expect(result).toEqual({
			principalId: p.id,
			clientId: p.clientId,
			credentialId: p.credentialId,
			scopes: ['content:read', 'content:write']
		});
	});

	it('accepts a body client_id equal to iss', async () => {
		const p = await withKey();
		const result = await auth(assertionInput(await sign(p, p.clientId), p.clientId));
		expect(result.credentialId).toBe(p.credentialId);
	});

	it('refuses an audience that is the token endpoint, or an array', async () => {
		const p = await withKey();
		expect(
			await refusal(
				assertionInput(await sign(p, p.clientId, { aud: `${ISSUER}/auth/oauth/token` }))
			)
		).toBe('invalid_client');
		expect(await refusal(assertionInput(await sign(p, p.clientId, { aud: [ISSUER] })))).toBe(
			'invalid_client'
		);
	});

	it('refuses an expiry ten minutes ahead', async () => {
		const p = await withKey();
		const exp = Math.floor(Date.now() / 1000) + 600;
		expect(await refusal(assertionInput(await sign(p, p.clientId, { exp })))).toBe(
			'invalid_client'
		);
	});

	it('refuses HS256 and alg none', async () => {
		const p = await withKey();
		const hs = await sign(
			{ alg: 'HS256', privateKey: new TextEncoder().encode('a'.repeat(32)) },
			p.clientId
		);
		expect(await refusal(assertionInput(hs))).toBe('invalid_client');

		const now = Math.floor(Date.now() / 1000);
		const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
		const unsigned = `${part({ alg: 'none' })}.${part({
			iss: p.clientId,
			sub: p.clientId,
			aud: ISSUER,
			jti: randomUUID(),
			exp: now + 120
		})}.`;
		expect(await refusal(assertionInput(unsigned))).toBe('invalid_client');
	});

	it('refuses iss differing from sub, and a body client_id differing from iss', async () => {
		const p = await withKey();
		expect(await refusal(assertionInput(await sign(p, p.clientId, { sub: 'someone-else' })))).toBe(
			'invalid_client'
		);
		const other = await withKey();
		expect(await refusal(assertionInput(await sign(p, p.clientId), other.clientId))).toBe(
			'invalid_client'
		);
	});

	it('refuses an assertion that is not a JWT, or too long', async () => {
		expect(await refusal(assertionInput('not-a-jwt'))).toBe('invalid_client');
		expect(await refusal(assertionInput('a'.repeat(9000)))).toBe('invalid_client');
	});

	it('refuses the wrong assertion type', async () => {
		const p = await withKey();
		expect(
			await refusal({
				...none,
				clientAssertionType: 'urn:example:other',
				clientAssertion: await sign(p, p.clientId)
			})
		).toBe('invalid_client');
	});

	it('refuses the same assertion twice', async () => {
		const p = await withKey();
		const assertion = await sign(p, p.clientId);
		expect((await auth(assertionInput(assertion))).credentialId).toBe(p.credentialId);
		expect(await refusal(assertionInput(assertion))).toBe('invalid_client');
	});

	it('records no jti for an assertion with a bad signature', async () => {
		const p = await withKey();
		const stranger = await generateKeyPair('ES256');
		const before = await jtiRows(p.clientId);
		const forged = await sign({ alg: 'ES256', privateKey: stranger.privateKey }, p.clientId);
		expect(await refusal(assertionInput(forged))).toBe('invalid_client');
		expect(await jtiRows(p.clientId)).toBe(before);
	});

	it('records no jti for a verified assertion refused on its audience', async () => {
		const p = await withKey();
		const before = await jtiRows(p.clientId);
		const bad = await sign(p, p.clientId, { aud: `${ISSUER}/auth/oauth/token` });
		expect(await refusal(assertionInput(bad))).toBe('invalid_client');
		expect(await jtiRows(p.clientId)).toBe(before);
	});

	it('accepts either of two live keys during a rotation', async () => {
		const p = await withKey('ES256');
		const second = await keyFor(p.id, 'EdDSA');
		expect((await auth(assertionInput(await sign(p, p.clientId)))).credentialId).toBe(
			p.credentialId
		);
		expect((await auth(assertionInput(await sign(second, p.clientId)))).credentialId).toBe(
			second.credentialId
		);
	});

	it('refuses a revoked key', async () => {
		const p = await withKey();
		await revokeCredential(db, {
			principalId: p.id,
			credentialId: p.credentialId,
			byStaffId: staff
		});
		expect(await refusal(assertionInput(await sign(p, p.clientId)))).toBe('invalid_client');
	});
});

describe('throttle', () => {
	it('lets the right secret through after nine wrong ones', async () => {
		const p = await withSecret();
		for (let i = 0; i < 9; i++) {
			expect(await refusal({ ...none, clientId: p.clientId, clientSecret: 'wrong' })).toBe(
				'invalid_client'
			);
		}
		const result = await auth({ ...none, clientId: p.clientId, clientSecret: p.secret });
		expect(result.credentialId).toBe(p.credentialId);
	});

	it('refuses the right secret after ten wrong ones', async () => {
		const p = await withSecret();
		for (let i = 0; i < 10; i++) {
			expect(await refusal({ ...none, clientId: p.clientId, clientSecret: 'wrong' })).toBe(
				'invalid_client'
			);
		}
		expect(await refusal({ ...none, clientId: p.clientId, clientSecret: p.secret })).toBe(
			'invalid_client'
		);
	});

	it('refunds a success, so successes alone are never throttled', async () => {
		const p = await withSecret();
		for (let i = 0; i < 12; i++) {
			await auth({ ...none, clientId: p.clientId, clientSecret: p.secret });
		}
	});

	it('throttles by address across client ids', async () => {
		const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}-${randomUUID()}`;
		ips.push(ip);
		for (let i = 0; i < 10; i++) {
			const unknown = `tcp_${randomUUID()}`;
			clientIds.push(unknown);
			await refusal({ ...none, clientId: unknown, clientSecret: 'wrong', ip });
		}
		const p = await withSecret();
		expect(await refusal({ ...none, clientId: p.clientId, clientSecret: p.secret, ip })).toBe(
			'invalid_client'
		);
	});

	it('does not lock a key client out by assertions naming its iss', async () => {
		const p = await withKey();
		const stranger = await generateKeyPair('ES256');
		const attacker = `203.0.113.7-${randomUUID()}`;
		const genuine = `203.0.113.8-${randomUUID()}`;
		ips.push(attacker, genuine);
		for (let i = 0; i < 10; i++) {
			const forged = await sign({ alg: 'ES256', privateKey: stranger.privateKey }, p.clientId);
			expect(await refusal({ ...assertionInput(forged), ip: attacker })).toBe('invalid_client');
		}
		const result = await auth({ ...assertionInput(await sign(p, p.clientId)), ip: genuine });
		expect(result.credentialId).toBe(p.credentialId);
	});

	// A request whose address could not be read shares one bucket rather than
	// skipping the address count: an assertion spends no client unit, so it would
	// otherwise be throttled by nothing at all.
	it('throttles attempts with no address in one shared bucket', async () => {
		ips.push('unknown');
		const p = await withKey();
		const stranger = await generateKeyPair('ES256');
		try {
			for (let i = 0; i < 10; i++) {
				const forged = await sign({ alg: 'ES256', privateKey: stranger.privateKey }, p.clientId);
				expect(await refusal({ ...assertionInput(forged), ip: undefined })).toBe('invalid_client');
			}
			expect(await refusal({ ...assertionInput(await sign(p, p.clientId)), ip: undefined })).toBe(
				'invalid_client'
			);
		} finally {
			// Shared by every caller without an address: emptied at once, not at the end.
			await db.delete(rateLimit).where(eq(rateLimit.key, rateLimitKey('sp-auth:ip', 'unknown')));
		}
	});

	it('throttles assertions by address', async () => {
		const p = await withKey();
		const stranger = await generateKeyPair('ES256');
		const ip = `203.0.113.9-${randomUUID()}`;
		ips.push(ip);
		for (let i = 0; i < 10; i++) {
			const forged = await sign({ alg: 'ES256', privateKey: stranger.privateKey }, p.clientId);
			expect(await refusal({ ...assertionInput(forged), ip })).toBe('invalid_client');
		}
		expect(await refusal({ ...assertionInput(await sign(p, p.clientId)), ip })).toBe(
			'invalid_client'
		);
	});
});
