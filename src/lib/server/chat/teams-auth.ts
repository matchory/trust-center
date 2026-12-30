import { createLocalJWKSet, decodeJwt, errors, jwtVerify, type JWTPayload } from 'jose';
import { issuerKeySet, type IssuerKeyOptions } from '../oauth/issuer-keys';

const ISSUER = 'https://api.botframework.com';
const KEYS: IssuerKeyOptions = {
	discoveryUrl: 'https://login.botframework.com/v1/.well-known/openidconfiguration',
	// Microsoft publishes some two hundred keys with their certificates.
	limits: { maxBytes: 4 * 1024 * 1024, timeoutMs: 5000 }
};
const MAX_TOKEN_LENGTH = 16 * 1024;

export type TeamsKeySource = (
	issuer: string,
	options: IssuerKeyOptions
) => ReturnType<typeof issuerKeySet>;

/** The claims of a token that Microsoft's bot service issued for this bot and for Teams, or null. */
export async function verifyTeamsToken(
	authorization: string | null,
	appId: string,
	{ keys = issuerKeySet, now = new Date() }: { keys?: TeamsKeySource; now?: Date } = {}
): Promise<JWTPayload | null> {
	const token = /^Bearer ([\w.-]+)$/i.exec(authorization ?? '')?.[1];
	if (!token || token.length > MAX_TOKEN_LENGTH) return null;

	const verify = async (forceRefresh: boolean) => {
		const set = await keys(ISSUER, { ...KEYS, forceRefresh });
		// The key set also signs for other channels, whose tokens must not pass for Teams'.
		const forTeams = set.keys.filter((key) => {
			const { endorsements } = key as { endorsements?: unknown };
			return Array.isArray(endorsements) && endorsements.includes('msteams');
		});
		return jwtVerify(token, createLocalJWKSet({ keys: forTeams }), {
			algorithms: ['RS256'],
			issuer: ISSUER,
			audience: appId,
			clockTolerance: 5 * 60,
			currentDate: now,
			requiredClaims: ['exp']
		});
	};

	try {
		// Before any key is fetched, so that a made-up token costs no request.
		const { iss, aud } = decodeJwt(token);
		if (iss !== ISSUER || aud !== appId) return null;
		try {
			return (await verify(false)).payload;
		} catch (cause) {
			if (!(cause instanceof errors.JWKSNoMatchingKey)) throw cause;
			return (await verify(true)).payload;
		}
	} catch {
		return null;
	}
}
