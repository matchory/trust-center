import * as client from 'openid-client';
import { getConfig } from '../config';

let cached: client.Configuration | undefined;

// Node's `URL.hostname` keeps the brackets of an IPv6 address.
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export async function getOidcConfig(): Promise<client.Configuration> {
	if (!cached) {
		const config = getConfig();
		const issuerUrl = new URL(config.oidc.issuer);
		const isInsecureLoopback =
			issuerUrl.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(issuerUrl.hostname);

		cached = await client.discovery(
			issuerUrl,
			config.oidc.clientId,
			config.oidc.clientSecret,
			undefined,
			// Not per request: it lifts HTTPS enforcement from this cached configuration for good, the
			// client secret's exchange included. Loopback issuers only.
			isInsecureLoopback ? { execute: [client.allowInsecureRequests] } : undefined
		);
	}
	return cached;
}

export function redirectUri(): string {
	return new URL('/auth/sso/callback', getConfig().baseUrl).toString();
}

export interface PendingLogin {
	url: string;
	state: string;
	codeVerifier: string;
}

export const OIDC_STATE_COOKIE = '__Host-tc_oidc_state';
export const OIDC_VERIFIER_COOKIE = '__Host-tc_oidc_verifier';
export const OIDC_RETURN_COOKIE = '__Host-tc_oidc_return';

// `__Host-`, so a sibling host cannot plant its own state and complete its sign-in in this browser.
export const OIDC_FLOW_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax',
	secure: true
} as const;

// In the state, not a cookie: a browser that keeps no cookies would restart for ever.
const RESTARTED = '.restarted';

export function wasRestarted(state: string | null): boolean {
	return state?.endsWith(RESTARTED) ?? false;
}

export async function beginLogin(options: { restarted?: boolean } = {}): Promise<PendingLogin> {
	const oidc = await getOidcConfig();
	const codeVerifier = client.randomPKCECodeVerifier();
	const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
	const state = client.randomState() + (options.restarted ? RESTARTED : '');

	const url = client.buildAuthorizationUrl(oidc, {
		redirect_uri: redirectUri(),
		scope: getConfig().oidc.scopes,
		code_challenge: codeChallenge,
		code_challenge_method: 'S256',
		state
	});

	return { url: url.toString(), state, codeVerifier };
}

export async function completeLogin(
	currentUrl: URL,
	expected: { state: string; codeVerifier: string }
): Promise<Record<string, unknown>> {
	const oidc = await getOidcConfig();

	const tokens = await client.authorizationCodeGrant(oidc, currentUrl, {
		pkceCodeVerifier: expected.codeVerifier,
		expectedState: expected.state
	});

	const claims = tokens.claims();
	if (!claims) throw new Error('ID token contained no claims');

	return claims as unknown as Record<string, unknown>;
}
