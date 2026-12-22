import type { RequestEvent } from '@sveltejs/kit';
import { getConfig } from '../config/index';
import type { Db } from '../db';
import { bearerToken } from '../http/bearer';
import { clientIp } from '../http/client-ip';
import { OAuthError } from '../oauth/errors';
import {
	recordTokenRefusal,
	verifyAccessToken,
	type GrantCaller,
	type ServiceCaller
} from '../oauth/tokens';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { routeProblem } from './problem';
import { problemResponse, unauthorized } from './respond';

export interface Authenticated {
	who: GrantCaller | ServiceCaller;
	bearer: string;
	caller: { ip?: string; ua?: string };
}

/** The limit is spent before any scope is checked, so refused calls are throttled too. */
export async function authenticateApi(
	db: Db,
	event: RequestEvent
): Promise<Authenticated | Response> {
	const config = getConfig();
	const bearer = bearerToken(event.request.headers.get('authorization'));
	if (!bearer) return unauthorized();

	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined
	};
	let who: GrantCaller | ServiceCaller;
	try {
		who = await verifyAccessToken(db, bearer, `${config.baseUrl}/api/v2`);
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	const limited = await consumeRateLimit(db, {
		key:
			who.kind === 'service'
				? rateLimitKey('api2:service', who.principalId)
				: rateLimitKey('api2:grant', who.grantId),
		limit: config.apiRateLimitPerMinute,
		windowSeconds: 60
	});
	if (!limited.allowed) {
		return problemResponse(routeProblem('rate-limited'), {
			'retry-after': String(limited.retryAfterSeconds)
		});
	}

	return { who, bearer, caller };
}
