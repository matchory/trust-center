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
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import {
	assertionGrantOffered,
	exchangeAddress,
	staffWithAddress
} from '#lib/server/oauth/enterprise.ts';
import { revokeStaffGrants } from '#lib/server/oauth/grants.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { reconcileLogin } from '#lib/server/scim/users.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { clipText } from '#lib/server/text-input.ts';
import type { RequestHandler } from './$types';
import { safeReturnPath } from '#lib/server/auth/return-to.ts';
import { type SignInFailure, signInFailedPath } from '#lib/server/auth/sign-in-failure.ts';

/**
 * How many failures are recorded an hour; see `recordFailure`. Two kinds, each
 * with allowances of its own, so that one kind cannot use up the record of
 * the other:
 *
 * - `open`: an IdP error or a state that does not match, which anyone can send
 *   with nothing.
 * - `flow`: what fails past the state check, a code that does not exchange or
 *   claims that are missing. Each costs the caller a sign-in started at
 *   `/auth/sso/login`, which is itself limited per address.
 *
 * Each kind has an allowance per client address and one shared by every
 * address, since a routed IPv6 /48 is 65,536 /64s. The first failure past a
 * shared allowance in its hour writes one `staff.login_failures_suppressed`
 * event instead, so a review sees that recording stopped, and when.
 */
const RECORDED_PER_ADDRESS = { open: 10, flow: 30 } as const;
const RECORDED_IN_ALL = { open: 1000, flow: 1000 } as const;
/** An OAuth error code is a short token (RFC 6749 §4.1.2.1). */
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

	/**
	 * Every failed callback is an event a security review asks about, and until
	 * now they were the only auth outcomes going unrecorded. The actor is
	 * `staff-unresolved` because no staff_user row was reached; where an OIDC
	 * subject is even available it belongs in `meta`, never in an id column
	 * shared with real staff_user ids.
	 *
	 * `meta` never carries the authorization code, the client secret, or a raw
	 * error `cause` — `openid-client` attaches the whole callback request to its
	 * errors, which is the exact mistake `handleError` exists to prevent.
	 *
	 * Anyone can call this URL with no session at all, and the log is never
	 * pruned and is copied to the audit sink, so only so many failures an hour
	 * are recorded (`RECORDED_PER_ADDRESS`, `RECORDED_IN_ALL`) and the rest are
	 * only answered: nobody may write to the log without end.
	 */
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
		// Counted only for what an address was allowed, so one address over its
		// own allowance does not spend everyone's.
		const all = await consumeRateLimit(db, {
			key: rateLimitKey(`sso-failure:${kind}-all`, 'all'),
			limit: RECORDED_IN_ALL[kind],
			windowSeconds: 3600
		});
		if (!all.allowed) {
			// Exactly one caller sees the count step past the limit: the upsert
			// that counts is one statement.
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

	/**
	 * A sign-in refused at the IdP ends what acts for the person, and closes
	 * the window an assertion exchange reads: `disabled_at` is not set by
	 * these refusals, so a `last_login_at` left as it was would let Claude make
	 * a fresh connection with the role the row still holds. One transaction,
	 * with the person locked first as every grant-creating path locks them, so
	 * an exchange either committed before and its grant is revoked here, or
	 * comes after and finds the window closed.
	 */
	// To a page rather than `error()`: see `sign-in-failure.ts`.
	function fail(reason: SignInFailure): never {
		redirect(303, signInFailedPath(reason, locals.locale));
	}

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

	// The IdP refused before we ever get a code — consent declined, an account
	// locked out, an unregistered client. Checked before the exchange, which
	// would otherwise fail with a far less specific error.
	const idpError = url.searchParams.get('error');
	if (idpError) {
		// Both are whatever the URL says, and the URL is anyone's to write.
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
	// Checked again here, not trusted from the login's check: the cookie is the
	// browser's to send, and only a console path may come back out of it.
	const returnTo = safeReturnPath(cookies.get(OIDC_RETURN_COOKIE) ?? null);

	cookies.delete(OIDC_STATE_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);
	cookies.delete(OIDC_VERIFIER_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);
	cookies.delete(OIDC_RETURN_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);

	// Compared here as well as by openid-client, which would refuse a mismatch
	// too, but as an opaque "invalid response" indistinguishable from a forged
	// token. A second sign-in started before the first came back (a double
	// click, another tab) overwrites the cookie, and the first tab's callback
	// then lands here: an expired attempt, not a fault.
	//
	// A callback with no flow cookie at all is recorded too. Its cookies may
	// have lapsed while the person was at the IdP, or a code may have been
	// pushed into a browser that never started a sign-in, and the request
	// cannot tell which; it is recorded within the `open` allowances.
	if (!state || !codeVerifier || url.searchParams.get('state') !== state) {
		await recordFailure('state_mismatch');
		fail('expired');
	}

	let claims: Record<string, unknown>;
	try {
		claims = await completeLogin(url, { state, codeVerifier });
	} catch (cause) {
		// A replayed code, a token endpoint that rejected us, an ID token that
		// did not verify. The error never reaches `meta`, because openid-client
		// attaches the callback request (authorization code and all) to it.
		await recordFailure('code_exchange_failed');
		// Logged here, since it is not rethrown for `handleError` to log, and with
		// what openid-client's wrapper hides: its own message is one sentence for
		// some sixty checks ("invalid response encountered"), and the specific
		// one is on the oauth4webapi error it wraps. Only names, codes and
		// messages, which are fixed library strings; the objects themselves carry
		// the callback parameters and the token response.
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
		// No staff_user row exists for a denied login (we never create one for
		// someone we just refused), so there is no staff_user id to use as the
		// actor/subject — the OIDC subject lives only in `meta`, never in an
		// identifier column shared with real staff_user ids.
		//
		// Naming the staff member's email, OIDC subject and groups here is
		// deliberate and permanent. Spec §10 confines *requester* personal data
		// to ip/ua/actor_id and places staff outside that restriction, because
		// an access review has to answer "which IdP identity was this, and what
		// did the IdP claim" long after the staff_user row is gone — which
		// actor_id alone cannot. The table is append-only, so these rows can
		// never be corrected or redacted; changing the policy means a migration
		// that stops *future* writes, never an UPDATE of what is already here.
		//
		// This is the `no_role` failure. It keeps its own action rather than
		// joining `staff.login_failed`, because it already carries strictly more
		// — the claims that produced the refusal — and one callback must not
		// write two events for one outcome.
		await recordEvent(db, {
			action: 'staff.login.denied',
			actor: { type: 'staff-unresolved', id: null },
			ip,
			ua,
			meta: { oidcSub: sub, email, groups }
		});
		// The row this sign-in would have updated, by the key `upsertStaffUser`
		// writes it under: the IdP's verified subject. A person removed from every
		// group has no role left to lend an agent, and `disabled_at`, the one thing
		// a refresh and `/mcp` read, is not set by this refusal; nor would an
		// assertion exchange be stopped while `last_login_at` stood. Their console
		// sessions end too: one left open would consent a new agent with the role
		// the row still holds.
		//
		// When no row has the subject (the IdP issued a new one for the same
		// person), the row an assertion exchange would find for the address is
		// closed instead, on the exchange's own terms: the exchange offered at
		// all, the address passing its checks (`exchangeAddress`), and exactly
		// one row having it, since the exchange connects nobody when two do. An
		// address the IdP marks as unverified closes nothing, and neither does
		// one it says anything but "verified" about: on an IdP that lets a person
		// edit their own address, one with no role could otherwise end an
		// admin's sessions at will. One that says nothing (Entra by default) is
		// taken as the exchange takes it. Only to end things: the address is
		// never what lets anyone in.
		const bySubject = await db
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.oidcSub, sub));
		const address = assertionGrantOffered() ? exchangeAddress(email) : null;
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

	// Before the `disabledAt` check, because the SCIM record can refuse a login
	// that `disabledAt` does not yet: a row never linked to its record, whose
	// last login predates the deactivation (`scim/users.ts`).
	const usernameClaim = claims[config.oidc.usernameClaim];
	const verdict = await reconcileLogin(
		db,
		user.id,
		typeof usernameClaim === 'string' && usernameClaim !== '' ? usernameClaim : null
	);
	if (verdict !== 'allowed') {
		// A row the deactivation could not reach — its stored sign-in name was
		// missing or different then — may still hold a live session elsewhere.
		// This refusal is the first moment the record and the row are known to
		// belong together, so whatever session the row still holds ends here too.
		// So does every agent acting for them: a refresh and `/mcp` look only at
		// `disabledAt`, which this row does not have.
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

	// Only here, past every refusal: this is the moment the person's agents are
	// measured against.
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

/**
 * The name, `code` and message of an openid-client or oauth4webapi error, and
 * an OAuth error response's `error` code. Never `cause`, `body`, `response` or
 * `parameters`: those hold the authorization code and the tokens.
 */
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
