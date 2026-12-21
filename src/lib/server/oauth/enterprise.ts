import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthAssertionJti, oauthGrant, staffUser } from '../db/schema';
import { CLAUDE_CLIENT_ID, MAX_ASSERTION_LENGTH, verifyAssertion } from './assertion';
import { agentResources } from './authorize';
import { resolveClient, type GuardedFetchOptions } from './clients';
import { OAuthError } from './errors';
import { blocksConnection } from './grants';
import {
	issueAccessToken,
	signInRefusal,
	type AccessTokenResponse,
	type SignInRefusal,
	type TokenCaller
} from './tokens';

interface ExchangeInput {
	assertion: string;
	clientIdUrl: string;
	resource?: string;
	/** Where the request came from, for the grant's creation event. */
	caller?: TokenCaller;
	/** Test seam; defaults to the clock. */
	now?: Date;
	/** Tests: key and client-document fetching. */
	keys?: Parameters<typeof verifyAssertion>[1]['keys'];
	clientFetch?: GuardedFetchOptions;
	/** Test seams, defaulting to `getConfig().mcp` (read once per process); never from a request. */
	trustedIssuers?: string[];
	emailDomains?: string[];
	agentSignInMaxAgeDays?: number;
}

/** `issuerKeySet`'s refusal, logged as it is and answered as any other bad assertion. */
const KEYS_UNAVAILABLE = 'issuer keys could not be fetched';

/** A live grant is for the subject it was made for; another one at the same address is refused. */
const SUBJECT_DIFFERS = 'assertion subject differs from the connected one';

/** The refusal for a connection a revoked grant blocks; the Agents page is where it is lifted. */
export const REVOKED_DESCRIPTION = "revoked; allow it again on the trust center's Agents page";

/**
 * Whether the token endpoint takes the assertion grant, and the metadata lists
 * it: only with an issuer to trust, so neither advertises what the other refuses.
 */
export function assertionGrantOffered(): boolean {
	return getConfig().mcp.trustedIssuers.length > 0;
}

/**
 * A Claude-issued identity assertion exchanged for an access token acting as
 * the staff member it names (enterprise-managed auth spec §The grant). Only an
 * access token: Claude sends a new assertion when it lapses.
 *
 * A refusal is not audited, since most come before there is a grant to name,
 * and the log is not open to anyone holding a string. Each writes one warning
 * line with the issuer and its reason. Never the email address: it is personal
 * data, and every description here is a fixed sentence so none can carry it.
 */
export async function exchangeAssertion(
	db: Db,
	input: ExchangeInput
): Promise<AccessTokenResponse> {
	// Resolved once, so the verifier and the log line agree on who is trusted.
	const trustedIssuers = input.trustedIssuers ?? getConfig().mcp.trustedIssuers;
	try {
		return await exchange(db, { ...input, trustedIssuers });
	} catch (error) {
		if (error instanceof OAuthError) {
			console.warn(
				JSON.stringify({
					level: 'warn',
					scope: 'oauth',
					issuer: claimedIssuer(input.assertion, trustedIssuers),
					message: error.description
				})
			);
			// Only the log says the keys could not be fetched: told to the client,
			// it would say this issuer is trusted, which a bad signature does not.
			if (error.description === KEYS_UNAVAILABLE) {
				throw new OAuthError('invalid_grant', 'assertion signature or claims are not valid');
			}
		}
		throw error;
	}
}

/** The `iss` an assertion claims, for the log; unverified, so only a trusted one is named. */
function claimedIssuer(assertion: string, trusted: string[]): string {
	// Not decoded past the cap, for the reason `verifyAssertion` refuses it.
	if (assertion.length > MAX_ASSERTION_LENGTH) return 'untrusted';
	try {
		const { iss } = decodeJwt(assertion);
		// Unverified and unbounded (the endpoint has no rate limit and a large body
		// limit), so only a trusted issuer is named; anything else is one word.
		return typeof iss === 'string' && trusted.includes(iss) ? iss : 'untrusted';
	} catch {
		return 'untrusted';
	}
}

/** Printable ASCII and nothing else: what an address must be to be compared by ASCII rules. */
const PLAIN_ADDRESS = /^[\x21-\x7e]+$/;

/** Lowercases A-Z alone, as Postgres's `lower()` does under the C collation. */
const asciiLower = (value: string) => value.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * The address an assertion exchange would look a person up by, or why it
 * would not. ASCII only, and folded by ASCII rules on both sides: Unicode case
 * folding maps some letters onto ASCII ones (U+212A, the Kelvin sign, lowers
 * to `k`), so an address an IdP let somebody register could otherwise find a
 * colleague's row, or pass the domain list in another spelling. Then the whole
 * domain after the last `@`, exactly: a subdomain is another organisation as
 * far as the list knows (spec §Configuration).
 *
 * The sign-in callback asks the same question before it closes a row by
 * address, so it closes exactly what an exchange could have opened.
 */
export function exchangeAddress(
	email: string,
	emailDomains: readonly string[] = getConfig().mcp.emailDomains
): { email: string } | { refused: 'email is not a plain address' | 'email domain is not allowed' } {
	if (!PLAIN_ADDRESS.test(email)) return { refused: 'email is not a plain address' };
	const folded = asciiLower(email);
	const at = folded.lastIndexOf('@');
	const domain = at > 0 ? folded.slice(at + 1) : '';
	if (!emailDomains.includes(domain)) return { refused: 'email domain is not allowed' };
	return { email: folded };
}

/**
 * The staff rows an assertion exchange finds for an address `exchangeAddress`
 * let through. Email is not unique on `staff_user` (rows are keyed on the IdP
 * subject), so this may name more than one.
 */
export function staffWithAddress(email: string): SQL {
	return sql`lower(${staffUser.email} COLLATE "C") = ${asciiLower(email)}`;
}

/** A sign-in refusal in this grant's own words. */
function refuseSignIn(refusal: SignInRefusal): void {
	if (refusal === 'disabled') throw new OAuthError('access_denied', 'person disabled');
	if (refusal === 'signin') {
		throw new OAuthError('access_denied', 'sign in to the trust center to connect agents');
	}
}

async function exchange(
	db: Db,
	input: ExchangeInput & { trustedIssuers: string[] }
): Promise<AccessTokenResponse> {
	const now = input.now ?? new Date();
	const { baseUrl, mcp } = getConfig();

	// Before the assertion is read: this grant is Claude's alone, and a request
	// naming any other client must not make the server fetch keys for it.
	if (input.clientIdUrl !== CLAUDE_CLIENT_ID) {
		throw new OAuthError('invalid_client', 'this grant is only for Claude');
	}

	const verified = await verifyAssertion(input.assertion, {
		clientIdUrl: input.clientIdUrl,
		resource: input.resource,
		trustedIssuers: input.trustedIssuers,
		audience: baseUrl,
		resources: agentResources(),
		now,
		keys: input.keys
	});

	// Always applied: config refuses a trusted issuer without a domain to go
	// with it.
	const address = exchangeAddress(verified.email, input.emailDomains ?? mcp.emailDomains);
	if ('refused' in address) throw new OAuthError('access_denied', address.refused);
	const { email } = address;

	// The whole address, case-insensitively by ASCII rules (`lower()` under the
	// C collation touches A-Z alone), dots and plus tags kept. Email is not
	// unique on `staff_user` (rows are keyed on the IdP subject), and guessing
	// between two rows could let an agent act as the wrong record.
	const people = await db
		.select({
			id: staffUser.id,
			disabledAt: staffUser.disabledAt,
			lastLoginAt: staffUser.lastLoginAt
		})
		.from(staffUser)
		.where(staffWithAddress(email))
		.limit(2);
	if (people.length !== 1) throw new OAuthError('access_denied', 'no single person has this email');
	const person = people[0]!;
	const staffId = person.id;

	const maxAgeDays = input.agentSignInMaxAgeDays ?? mcp.agentSignInMaxAgeDays;
	refuseSignIn(signInRefusal(person, now, maxAgeDays));

	// Only now, with the assertion trusted and its person found: an assertion
	// nobody trusted never makes the server fetch Claude's document.
	const client = await resolveClient(db, CLAUDE_CLIENT_ID, { ...input.clientFetch, now });

	return db.transaction(async (tx) => {
		// The person first, as a consent's approval and a SCIM deactivation lock
		// them, and always before any grant row, in the order that deactivation
		// takes them, so the two cannot deadlock. A deactivation in flight either
		// waits for this grant to commit and then revokes it, or committed first
		// and is seen here: checked outside, it could revoke the live grants and
		// miss the one this exchange is about to create.
		// The whole rule again, not only `disabled_at`: a refused sign-in clears
		// `last_login_at` under this lock, and one that committed after the read
		// above has nothing to revoke for a person with no grant yet.
		const [locked] = await tx
			.select({ disabledAt: staffUser.disabledAt, lastLoginAt: staffUser.lastLoginAt })
			.from(staffUser)
			.where(eq(staffUser.id, staffId))
			.for('update');
		refuseSignIn(signInRefusal(locked, now, maxAgeDays));

		// In this transaction: the same assertion presented twice at once waits
		// here on the other's uncommitted row and finds it spent, and an exchange
		// that fails later leaves its id unspent.
		const spent = await tx
			.insert(oauthAssertionJti)
			.values({ issuer: verified.issuer, jti: verified.jti, expiresAt: verified.expiresAt })
			.onConflictDoNothing()
			.returning({ jti: oauthAssertionJti.jti });
		if (spent.length === 0) throw new OAuthError('invalid_grant', 'assertion already used');

		const connection = and(eq(oauthGrant.staffUserId, staffId), eq(oauthGrant.clientId, client.id));
		// Revocation sticks (spec §Revocation sticks), decided inside the
		// transaction from every issuer grant of this person and client, locked
		// in `id` order. Read earlier, a revocation landing in between would leave
		// no live grant to reuse and this exchange would mint a fresh one, undoing
		// it. Locked, a revocation either committed first and is seen (a locking
		// read returns each row's committed version after waiting), or waits and
		// ends the grant this token belongs to.
		const grants = await tx
			.select({
				id: oauthGrant.id,
				issuer: oauthGrant.issuer,
				resource: oauthGrant.resource,
				revokedAt: oauthGrant.revokedAt,
				subject: oauthGrant.subject
			})
			.from(oauthGrant)
			.where(and(connection, isNotNull(oauthGrant.issuer)))
			.orderBy(oauthGrant.id)
			.for('no key update');
		// The rule itself is `blocksConnection`, the one the Agents page lists by.
		// A second statement sees a fresh snapshot, but nothing it reads can have
		// moved: every existing row is locked above, and a new issuer grant for
		// this person needs the person's lock, which this transaction holds.
		const [blocking] = await tx
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(and(connection, blocksConnection(tx as unknown as Db)))
			.limit(1);
		if (blocking) throw new OAuthError('access_denied', REVOKED_DESCRIPTION);

		// Reused and created per issuer and resource, as the live-grant index keys them.
		const identity = and(
			connection,
			eq(oauthGrant.resource, verified.resource),
			eq(oauthGrant.issuer, verified.issuer)
		);
		const live = grants.find(
			(grant) =>
				grant.issuer === verified.issuer && grant.resource === verified.resource && !grant.revokedAt
		);
		// The subject the grant was made for, not only the address: an address
		// the IdP hands to somebody else must not inherit the connection.
		if (live && live.subject !== verified.subject) {
			throw new OAuthError('access_denied', SUBJECT_DIFFERS);
		}
		// Nor make a connection of its own beside it, on the other resource: a
		// live grant of this issuer pins its subject. Only a live one. A standing
		// revocation that matters already refuses as revoked above, and one that
		// does not (an older grant, ended and then revoked again) has nothing on
		// the Agents page to lift it, so pinning on it would lock the person out.
		const pinned = grants.some(
			(grant) =>
				grant.issuer === verified.issuer &&
				grant.subject !== null &&
				grant.subject !== verified.subject &&
				!grant.revokedAt
		);
		if (pinned) throw new OAuthError('access_denied', SUBJECT_DIFFERS);
		// Through Claude, so the log shows where the grant and the tokens came from.
		const through = (grantId: string) =>
			({ type: 'staff', id: staffId, via: { grantId, clientHost: client.host } }) as const;

		let grantId = live?.id;
		if (!grantId) {
			const [created] = await tx
				.insert(oauthGrant)
				.values({
					staffUserId: staffId,
					clientId: client.id,
					clientHost: client.host,
					resource: verified.resource,
					consentedRole: 'admin',
					issuer: verified.issuer,
					subject: verified.subject,
					// The clock, not the transaction's start: the newest grant of an
					// issuer and resource is the last created, and under the person's
					// lock that is the last to commit, which `now()` need not be.
					createdAt: sql`clock_timestamp()`
				})
				.onConflictDoNothing({
					target: [
						oauthGrant.staffUserId,
						oauthGrant.clientId,
						oauthGrant.resource,
						oauthGrant.issuer
					],
					where: sql`${oauthGrant.issuer} IS NOT NULL AND ${oauthGrant.revokedAt} IS NULL`
				})
				.returning({ id: oauthGrant.id });
			if (created) {
				grantId = created.id;
				await recordEvent(tx, {
					action: 'oauth_grant.created',
					actor: through(created.id),
					subjectType: 'oauth_grant',
					subjectId: created.id,
					ip: input.caller?.ip,
					ua: input.caller?.ua,
					meta: { clientHost: client.host, resource: verified.resource, issuer: verified.issuer }
				});
			} else {
				// Unreachable while the person's lock serialises exchanges, and only
				// exchanges create issuer grants; the live-grant index is what holds
				// if that ever stops being so. The racing exchange's grant, committed by now.
				const [raced] = await tx
					.select({ id: oauthGrant.id, subject: oauthGrant.subject })
					.from(oauthGrant)
					.where(and(identity, isNull(oauthGrant.revokedAt)))
					.for('no key update');
				// Revoked in the moment between its commit and this read.
				if (!raced) throw new OAuthError('access_denied', REVOKED_DESCRIPTION);
				if (raced.subject !== verified.subject) {
					throw new OAuthError('access_denied', SUBJECT_DIFFERS);
				}
				grantId = raced.id;
			}
		}

		const tokens = await issueAccessToken(tx, grantId, now);
		await recordEvent(tx, {
			action: 'oauth_grant.assertion_exchanged',
			actor: through(grantId),
			subjectType: 'oauth_grant',
			subjectId: grantId,
			ip: input.caller?.ip,
			ua: input.caller?.ua,
			meta: { clientHost: client.host, issuer: verified.issuer }
		});
		return tokens;
	});
}
