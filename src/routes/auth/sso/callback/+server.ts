import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { recordEvent } from '#lib/server/audit/index.ts';
import {
	completeLogin,
	OIDC_RETURN_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	OIDC_FLOW_COOKIE_OPTIONS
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
import { clientIp } from '#lib/server/http/client-ip.ts';
import { revokeStaffGrants } from '#lib/server/oauth/grants.ts';
import { reconcileLogin } from '#lib/server/scim/users.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { RequestHandler } from './$types';
import { safeReturnPath } from '#lib/server/auth/return-to.ts';
import { type SignInFailure, signInFailedPath } from '#lib/server/auth/sign-in-failure.ts';

export const GET: RequestHandler = async (event) => {
	const { url, cookies, locals, request } = event;
	const db = getDb();
	const config = getConfig();

	const ip = clientIp(event) ?? undefined;
	const ua = request.headers.get('user-agent') ?? undefined;

	// `meta` never carries a `cause`: `openid-client` attaches the authorization code to its errors.
	async function recordFailure(reason: string, extra: Record<string, unknown> = {}) {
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
		await recordFailure('idp_error', {
			error: idpError,
			errorDescription: url.searchParams.get('error_description')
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
		fail('expired');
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
		// By the verified subject, never the address, which may pass to somebody else. `disabled_at` is
		// not set by this refusal, so sessions and agents end here.
		const [known] = await db
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.oidcSub, sub));
		if (known) {
			await revokeAllStaffSessions(db, known.id);
			await refuseAgents(known.id, 'no_role');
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

	redirect(303, returnTo ?? localizePath('/admin', locals.locale));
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
