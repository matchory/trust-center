import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { recordEvent } from '#lib/server/audit/index.ts';
import {
	completeLogin,
	OIDC_RETURN_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	OIDC_FLOW_COOKIE_OPTIONS,
	wasRestarted
} from '#lib/server/auth/oidc.ts';
import { extractGroups, mapRole } from '#lib/server/auth/roles.ts';
import {
	SESSION_COOKIE,
	STAFF_COOKIE_OPTIONS,
	createStaffSession,
	recordStaffLogin,
	revokeAllStaffSessions,
	upsertStaffUser
} from '#lib/server/auth/session.ts';
import { getConfig } from '#lib/server/config/index.ts';
import type { Db } from '#lib/server/db/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffUser } from '#lib/server/db/schema/index.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import {
	assertionGrantOffered,
	exchangeAddress,
	staffWithAddress
} from '#lib/server/oauth/enterprise.ts';
import { revokeStaffGrants } from '#lib/server/oauth/grants.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { reconcileLogin } from '#lib/server/scim/users.ts';
import { clipText } from '#lib/server/text-input.ts';
import type { RequestHandler } from './$types';
import { consolePath, safeReturnPath } from '#lib/server/auth/return-to.ts';
import { type SignInFailure, signInFailedPath } from '#lib/server/auth/sign-in-failure.ts';

/**
 * `open` failures anyone can send; `flow` ones need a started sign-in. Counted apart, so junk cannot
 * hide a replayed code, and across addresses too, because an IPv6 /48 holds 65,536 /64s.
 */
const RECORDED_PER_ADDRESS = { open: 10, flow: 30 } as const;
const RECORDED_IN_ALL = { open: 1000, flow: 1000 } as const;
const MAX_IDP_ERROR_LENGTH = 64;
const MAX_IDP_ERROR_DESCRIPTION_LENGTH = 256;

type FailureKind = keyof typeof RECORDED_PER_ADDRESS;
const FAILURE_KIND = {
	idp_error: 'open',
	state_mismatch: 'open',
	code_exchange_failed: 'flow',
	missing_claims: 'flow'
} as const satisfies Record<string, FailureKind>;

export const GET: RequestHandler = async (event) => {
	const { url, cookies, locals, request } = event;
	const db = getDb();
	const config = getConfig();

	const ip = clientIp(event) ?? undefined;
	const ua = request.headers.get('user-agent') ?? undefined;

	// Anyone can call this URL, and the log is never pruned, so recording is limited.
	// `meta` never carries a `cause`: `openid-client` attaches the authorization code to its errors.
	async function recordFailure(
		reason: keyof typeof FAILURE_KIND,
		extra: Record<string, unknown> = {}
	) {
		const kind: FailureKind = FAILURE_KIND[reason];
		const own = await consumeRateLimit(db, {
			key: rateLimitKey(`sso-failure:${kind}`, limiterAddress(ip ?? null)),
			limit: RECORDED_PER_ADDRESS[kind],
			windowSeconds: 3600
		});
		if (!own.allowed) return;
		const all = await consumeRateLimit(db, {
			key: rateLimitKey(`sso-failure:${kind}-all`, 'all'),
			limit: RECORDED_IN_ALL[kind],
			windowSeconds: 3600
		});
		if (!all.allowed) {
			if (all.count === RECORDED_IN_ALL[kind] + 1) {
				await recordEvent(db, {
					action: 'staff.login_failures_suppressed',
					actor: { type: 'system', id: null },
					meta: { kind, limit: RECORDED_IN_ALL[kind] }
				});
			}
			return;
		}
		await recordEvent(db, {
			action: 'staff.login_failed',
			actor: { type: 'staff-unresolved', id: null },
			ip,
			ua,
			meta: { reason, ...extra }
		});
	}

	function fail(reason: SignInFailure): never {
		redirect(303, signInFailedPath(reason, locals.locale));
	}

	// `disabled_at` stays unset, so without clearing `last_login_at` an exchange could reconnect.
	async function refuseAgents(staffId: string, reason: string) {
		await db.transaction(async (tx) => {
			await tx
				.select({ id: staffUser.id })
				.from(staffUser)
				.where(eq(staffUser.id, staffId))
				.for('update');
			await tx.update(staffUser).set({ lastLoginAt: null }).where(eq(staffUser.id, staffId));
			await revokeStaffGrants(tx as unknown as Db, { staffId, reason });
		});
	}

	const idpError = url.searchParams.get('error');
	if (idpError) {
		const description = url.searchParams.get('error_description');
		await recordFailure('idp_error', {
			error: clipText(idpError, MAX_IDP_ERROR_LENGTH),
			errorDescription:
				description === null ? null : clipText(description, MAX_IDP_ERROR_DESCRIPTION_LENGTH)
		});
		fail('idp');
	}

	const state = cookies.get(OIDC_STATE_COOKIE);
	const codeVerifier = cookies.get(OIDC_VERIFIER_COOKIE);
	// Checked again: the cookie is the browser's to send.
	const returnTo = safeReturnPath(cookies.get(OIDC_RETURN_COOKIE) ?? null);

	cookies.delete(OIDC_STATE_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);
	cookies.delete(OIDC_VERIFIER_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);
	cookies.delete(OIDC_RETURN_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);

	// Usually a second sign-in overwrote the cookie. openid-client would refuse it too, but opaquely.
	if (!state || !codeVerifier || url.searchParams.get('state') !== state) {
		await recordFailure('state_mismatch');
		if (locals.staff) redirect(303, consolePath(returnTo, locals.locale));
		if (wasRestarted(url.searchParams.get('state'))) fail('expired');
		const restart = new URLSearchParams({ restarted: '1' });
		if (returnTo) restart.set('returnTo', returnTo);
		redirect(303, `/auth/sso/login?${restart}`);
	}

	let claims: Record<string, unknown>;
	try {
		claims = await completeLogin(url, { state, codeVerifier });
	} catch (cause) {
		await recordFailure('code_exchange_failed');
		// openid-client's own message covers some sixty checks; the specific one is on its cause. Never
		// the objects themselves, which carry tokens.
		const inner = cause instanceof Error ? cause.cause : undefined;
		console.error(
			JSON.stringify({
				level: 'error',
				scope: 'auth',
				message: 'code exchange failed',
				error: describeError(cause),
				cause: describeError(inner)
			})
		);
		fail('exchange');
	}

	const sub = typeof claims.sub === 'string' ? claims.sub : null;
	const email = typeof claims.email === 'string' ? claims.email : null;
	const name = typeof claims.name === 'string' ? claims.name : (email ?? 'Unknown');
	if (!sub || !email) {
		await recordFailure('missing_claims', {
			hasSub: sub !== null,
			hasEmail: email !== null
		});
		fail('claims');
	}

	const groups = extractGroups(claims, config.oidc.groupsClaim);
	const role = mapRole(groups, {
		admin: config.oidc.adminGroup,
		approver: config.oidc.approverGroup,
		contributor: config.oidc.contributorGroup
	});

	if (role === null) {
		// Staff identity in `meta` is deliberate: an access review needs it, and only requester data is
		// barred.
		await recordEvent(db, {
			action: 'staff.login.denied',
			actor: { type: 'staff-unresolved', id: null },
			ip,
			ua,
			meta: { oidcSub: sub, email, groups }
		});
		// `disabled_at` is not set by this refusal, so sessions and agents end here. By the verified
		// subject; failing that, by the address, on an assertion exchange's terms.
		const bySubject = await db
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.oidcSub, sub));
		const address = assertionGrantOffered() ? exchangeAddress(email) : null;
		// Where people edit their own address, an unverified one could end an admin's sessions.
		const verified = claims.email_verified === undefined || claims.email_verified === true;
		const byAddress =
			bySubject.length === 0 && address && 'email' in address && verified
				? await db
						.select({ id: staffUser.id })
						.from(staffUser)
						.where(staffWithAddress(address.email))
						.limit(2)
				: [];
		const known = bySubject.length > 0 ? bySubject : byAddress.length === 1 ? byAddress : [];
		for (const person of known) {
			await revokeAllStaffSessions(db, person.id);
			await refuseAgents(person.id, 'no_role');
		}
		fail('no_role');
	}

	const user = await upsertStaffUser(db, { oidcSub: sub, email, name, role });

	// Before the `disabledAt` check: the SCIM record can refuse a login whose row was never linked to
	// it.
	const usernameClaim = claims[config.oidc.usernameClaim];
	const verdict = await reconcileLogin(
		db,
		user.id,
		typeof usernameClaim === 'string' && usernameClaim !== '' ? usernameClaim : null
	);
	if (verdict !== 'allowed') {
		if (verdict === 'scim_inactive') {
			await revokeAllStaffSessions(db, user.id);
			await refuseAgents(user.id, verdict);
		}
		await recordEvent(db, {
			action: 'staff.login.denied',
			actor: { type: 'staff', id: user.id },
			subjectType: 'staff',
			subjectId: user.id,
			ip,
			ua,
			meta: { reason: verdict, role }
		});
		fail(verdict === 'scim_inactive' ? 'scim_inactive' : 'no_username');
	}

	if (user.disabledAt !== null) {
		await recordEvent(db, {
			action: 'staff.login.denied',
			actor: { type: 'staff', id: user.id },
			subjectType: 'staff',
			subjectId: user.id,
			ip,
			ua,
			meta: { reason: 'disabled', role }
		});
		fail('disabled');
	}

	// Past every refusal: agents may act for days after this moment.
	await recordStaffLogin(db, user.id);

	// Before the new session is minted, or it would revoke itself.
	await revokeAllStaffSessions(db, user.id);

	const { token, expiresAt } = await createStaffSession(db, {
		staffUserId: user.id,
		ttlHours: config.sessionTtlHours,
		ip,
		ua
	});

	await recordEvent(db, {
		action: 'staff.login.succeeded',
		actor: { type: 'staff', id: user.id },
		subjectType: 'staff',
		subjectId: user.id,
		ip,
		ua,
		meta: { role }
	});

	cookies.set(SESSION_COOKIE, token, { ...STAFF_COOKIE_OPTIONS, expires: expiresAt });

	redirect(303, consolePath(returnTo, locals.locale));
};

// Never `cause`, `body`, `response` or `parameters`, which hold the authorization code and tokens.
function describeError(value: unknown): Record<string, unknown> | undefined {
	if (!(value instanceof Error)) return undefined;
	const { code, error } = value as { code?: unknown; error?: unknown };
	return {
		name: value.name,
		message: value.message,
		...(typeof code === 'string' ? { code } : {}),
		...(typeof error === 'string' ? { error } : {})
	};
}
