import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyTeamsToken } from '../../src/lib/server/chat/teams-auth';

const APP = '11111111-1111-4111-8111-111111111111';
const ISSUER = 'https://api.botframework.com';
const now = new Date('2026-12-29T12:00:00Z');
const at = (minutes: number) => Math.floor(now.getTime() / 1000) + minutes * 60;

let teams: CryptoKeyPair;
let other: CryptoKeyPair;
let published: JSONWebKeySet;

beforeAll(async () => {
	teams = await generateKeyPair('RS256');
	other = await generateKeyPair('RS256');
	const key = async (pair: CryptoKeyPair, kid: string, endorsements: string[]) =>
		Object.assign(await exportJWK(pair.publicKey), { kid, endorsements });
	published = {
		keys: [await key(teams, 'teams', ['msteams']), await key(other, 'other', ['webchat'])]
	};
});

function token(
	over: { iss?: string; aud?: string | string[]; exp?: number; kid?: string } = {},
	key = teams.privateKey
) {
	return new SignJWT({ serviceurl: 'https://smba.trafficmanager.net/emea/' })
		.setProtectedHeader({ alg: 'RS256', kid: over.kid ?? 'teams' })
		.setIssuer(over.iss ?? ISSUER)
		.setAudience(over.aud ?? APP)
		.setExpirationTime(over.exp ?? at(60))
		.sign(key);
}

const keys = vi.fn(async () => published);
const verify = async (jwt: string | Promise<string>) =>
	verifyTeamsToken(`Bearer ${await jwt}`, APP, { keys, now });

describe('verifyTeamsToken', () => {
	it('takes a token of the bot service for this bot', async () => {
		expect(await verify(token())).toMatchObject({ aud: APP });
	});

	it('refuses another audience, issuer or signature, and an expired one', async () => {
		expect(await verify(token({ aud: 'someone-else' }))).toBeNull();
		expect(await verify(token({ aud: [APP, 'someone-else'] }))).toBeNull();
		expect(await verify(token({ iss: 'https://evil.example' }))).toBeNull();
		expect(await verify(token({}, other.privateKey))).toBeNull();
		expect(await verify(token({ exp: at(-4) }))).not.toBeNull();
		expect(await verify(token({ exp: at(-6) }))).toBeNull();
	});

	it('refuses a key that is not endorsed for Teams', async () => {
		expect(await verify(token({ kid: 'other' }, other.privateKey))).toBeNull();
	});

	it('fetches no key for what is plainly not meant for this bot', async () => {
		keys.mockClear();
		await verify(token({ aud: 'someone-else' }));
		await verify('a.b.c');
		expect(await verifyTeamsToken(null, APP, { keys, now })).toBeNull();
		expect(await verifyTeamsToken('Basic abc', APP, { keys, now })).toBeNull();
		expect(keys).not.toHaveBeenCalled();
	});

	it('asks for the keys again when it does not know one, and refuses when there are none', async () => {
		keys.mockClear();
		expect(await verify(token({ kid: 'new' }))).toBeNull();
		expect(keys.mock.calls.map((call) => (call as unknown[])[1])).toMatchObject([
			{ forceRefresh: false },
			{ forceRefresh: true }
		]);
		keys.mockRejectedValueOnce(new Error('down'));
		expect(await verify(token())).toBeNull();
	});
});
