import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthAssertionJti, oauthGrant, staffUser } from '../db/schema';
import { CLAUDE_CLIENT_ID, verifyAssertion } from './assertion';
import { agentResources } from './authorize';
import { resolveClient, type GuardedFetchOptions } from './clients';
import { OAuthError } from './errors';
import {
	issueAccessToken,
	signInRefusal,
	type AccessTokenResponse,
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
		}
		throw error;
	}
}

/** The `iss` an assertion claims, for the log; unverified, so only a trusted one is named. */
function claimedIssuer(assertion: string, trusted: string[]): string {
	try {
		const { iss } = decodeJwt(assertion);
		// Unverified and unbounded (the endpoint has no rate limit and a large body
		// limit), so only a trusted issuer is named; anything else is one word.
		return typeof iss === 'string' && trusted.includes(iss) ? iss : 'untrusted';
	} catch {
		return 'untrusted';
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

	// The whole address after the last `@`, exactly: a subdomain is another
	// organisation as far as this list knows (spec §Configuration).
	const emailDomains = input.emailDomains ?? mcp.emailDomains;
	if (emailDomains.length > 0) {
		const at = verified.email.lastIndexOf('@');
		const domain = at > 0 ? verified.email.slice(at + 1).toLowerCase() : '';
		if (!emailDomains.includes(domain)) {
			throw new OAuthError('access_denied', 'email domain is not allowed');
		}
	}

	// The whole address, case-insensitively, dots and plus tags kept. Email is
	// not unique on `staff_user` (rows are keyed on the IdP subject), and
	// guessing between two rows could let an agent act as the wrong record.
	const people = await db
		.select({
			id: staffUser.id,
			disabledAt: staffUser.disabledAt,
			lastLoginAt: staffUser.lastLoginAt
		})
		.from(staffUser)
		.where(sql`lower(${staffUser.email}) = lower(${verified.email})`)
		.limit(2);
	if (people.length !== 1) throw new OAuthError('access_denied', 'no single person has this email');
	const person = people[0]!;
	const staffId = person.id;

	const refusal = signInRefusal(
		person,
		now,
		input.agentSignInMaxAgeDays ?? mcp.agentSignInMaxAgeDays
	);
	if (refusal === 'disabled') throw new OAuthError('access_denied', 'person disabled');
	if (refusal === 'signin') {
		throw new OAuthError('access_denied', 'sign in to the trust center to connect agents');
	}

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
		const [locked] = await tx
			.select({ disabledAt: staffUser.disabledAt })
			.from(staffUser)
			.where(eq(staffUser.id, staffId))
			.for('update');
		if (!locked || locked.disabledAt !== null) {
			throw new OAuthError('access_denied', 'person disabled');
		}

		// In this transaction: the same assertion presented twice at once waits
		// here on the other's uncommitted row and finds it spent, and an exchange
		// that fails later leaves its id unspent.
		const spent = await tx
			.insert(oauthAssertionJti)
			.values({ issuer: verified.issuer, jti: verified.jti, expiresAt: verified.expiresAt })
			.onConflictDoNothing()
			.returning({ jti: oauthAssertionJti.jti });
		if (spent.length === 0) throw new OAuthError('invalid_grant', 'assertion already used');

		const connection = and(
			eq(oauthGrant.staffUserId, staffId),
			eq(oauthGrant.clientId, client.id),
			eq(oauthGrant.resource, verified.resource)
		);
		// Revocation sticks (spec §Revocation sticks), decided from one read of
		// every issuer grant for this connection, inside the transaction and
		// locked in `id` order. Read earlier, a revocation landing in between
		// would leave no live grant to reuse and this exchange would mint a fresh
		// one, undoing it. Locked, a revocation either committed first and is seen
		// (a locking read returns each row's committed version after waiting), or
		// waits and ends the grant this token belongs to.
		//
		// A grant blocks when it is the newest of its own issuer and is revoked
		// and not allowed again. Per issuer, so a newer grant of another issuer
		// cannot hide the revocation of an older one; across issuers, so a person
		// who revoked Claude is not reconnected through a second trusted Claude
		// organisation. Consent grants (null issuer) are outside it: revoking one
		// is about the consent, not about what the organisation's Claude may do.
		const grants = await tx
			.select({
				id: oauthGrant.id,
				issuer: oauthGrant.issuer,
				createdAt: oauthGrant.createdAt,
				revokedAt: oauthGrant.revokedAt,
				reallowedAt: oauthGrant.reallowedAt
			})
			.from(oauthGrant)
			.where(and(connection, isNotNull(oauthGrant.issuer)))
			.orderBy(oauthGrant.id)
			.for('no key update');
		const newest = new Map<string, (typeof grants)[number]>();
		for (const grant of grants) {
			const seen = newest.get(grant.issuer!);
			if (
				!seen ||
				grant.createdAt > seen.createdAt ||
				(grant.createdAt.getTime() === seen.createdAt.getTime() && grant.id > seen.id)
			) {
				newest.set(grant.issuer!, grant);
			}
		}
		if ([...newest.values()].some((grant) => grant.revokedAt && !grant.reallowedAt)) {
			throw new OAuthError('access_denied', REVOKED_DESCRIPTION);
		}

		// Reused and created per issuer, as the live-grant index keys them.
		const identity = and(connection, eq(oauthGrant.issuer, verified.issuer));
		const live = grants.find((grant) => grant.issuer === verified.issuer && !grant.revokedAt);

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
					issuer: verified.issuer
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
					actor: { type: 'staff', id: staffId },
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
					.select({ id: oauthGrant.id })
					.from(oauthGrant)
					.where(and(identity, isNull(oauthGrant.revokedAt)))
					.for('no key update');
				// Revoked in the moment between its commit and this read.
				if (!raced) throw new OAuthError('access_denied', REVOKED_DESCRIPTION);
				grantId = raced.id;
			}
		}

		return issueAccessToken(tx, grantId, now);
	});
}
