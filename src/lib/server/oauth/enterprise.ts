import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthAssertionJti, oauthGrant, staffUser } from '../db/schema';
import { CLAUDE_CLIENT_ID, MAX_ASSERTION_LENGTH, verifyAssertion } from './assertion';
import { agentResources } from './authorize';
import { resolveClient } from './clients';
import type { GuardedFetchOptions } from './fetch-guard';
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
	caller?: TokenCaller;
	now?: Date;
	keys?: Parameters<typeof verifyAssertion>[1]['keys'];
	clientFetch?: GuardedFetchOptions;
	trustedIssuers?: string[];
	emailDomains?: string[];
	agentSignInMaxAgeDays?: number;
}

const KEYS_UNAVAILABLE = 'issuer keys could not be fetched';

const SUBJECT_DIFFERS = 'assertion subject differs from the connected one';

export const REVOKED_DESCRIPTION = "revoked; allow it again on the trust center's Agents page";

export function assertionGrantOffered(): boolean {
	return getConfig().mcp.trustedIssuers.length > 0;
}

/** The warning never carries the email address: it is personal data. */
export async function exchangeAssertion(
	db: Db,
	input: ExchangeInput
): Promise<AccessTokenResponse> {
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
			// Told to the client, this would reveal that the issuer is trusted.
			if (error.description === KEYS_UNAVAILABLE) {
				throw new OAuthError('invalid_grant', 'assertion signature or claims are not valid');
			}
		}
		throw error;
	}
}

function claimedIssuer(assertion: string, trusted: string[]): string {
	if (assertion.length > MAX_ASSERTION_LENGTH) return 'untrusted';
	try {
		const { iss } = decodeJwt(assertion);
		// Unverified and unbounded, so only a trusted issuer is named.
		return typeof iss === 'string' && trusted.includes(iss) ? iss : 'untrusted';
	} catch {
		return 'untrusted';
	}
}

const PLAIN_ADDRESS = /^[\x21-\x7e]+$/;

/** Lowercases A-Z alone, as Postgres's `lower()` does under the C collation. */
const asciiLower = (value: string) => value.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * Unicode folding maps some letters onto ASCII (U+212A lowers to `k`), so another address could
 * match a colleague's row or pass the domain list.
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

/** May match several rows: email is not unique on `staff_user`. */
export function staffWithAddress(email: string): SQL {
	return sql`lower(${staffUser.email} COLLATE "C") = ${asciiLower(email)}`;
}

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

	const address = exchangeAddress(verified.email, input.emailDomains ?? mcp.emailDomains);
	if ('refused' in address) throw new OAuthError('access_denied', address.refused);
	const { email } = address;

	// Email is not unique on `staff_user`; a guess could act as the wrong person.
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

	// Only now, so an untrusted assertion never makes the server fetch a document.
	const client = await resolveClient(db, CLAUDE_CLIENT_ID, { ...input.clientFetch, now });

	return db.transaction(async (tx) => {
		// The person before any grant row, as a SCIM deactivation locks, or the two deadlock. Checked
		// again: a refused sign-in may have cleared `last_login_at` since the read above.
		const [locked] = await tx
			.select({ disabledAt: staffUser.disabledAt, lastLoginAt: staffUser.lastLoginAt })
			.from(staffUser)
			.where(eq(staffUser.id, staffId))
			.for('update');
		refuseSignIn(signInRefusal(locked, now, maxAgeDays));

		// In this transaction, so an exchange that fails later leaves the id unspent.
		const spent = await tx
			.insert(oauthAssertionJti)
			.values({ issuer: verified.issuer, jti: verified.jti, expiresAt: verified.expiresAt })
			.onConflictDoNothing()
			.returning({ jti: oauthAssertionJti.jti });
		if (spent.length === 0) throw new OAuthError('invalid_grant', 'assertion already used');

		const connection = and(eq(oauthGrant.staffUserId, staffId), eq(oauthGrant.clientId, client.id));
		// Locked in `id` order, so a concurrent revocation is not undone by the grant created below.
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
		const [blocking] = await tx
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(and(connection, blocksConnection(tx as unknown as Db)))
			.limit(1);
		if (blocking) throw new OAuthError('access_denied', REVOKED_DESCRIPTION);

		const identity = and(
			connection,
			eq(oauthGrant.resource, verified.resource),
			eq(oauthGrant.issuer, verified.issuer)
		);
		const live = grants.find(
			(grant) =>
				grant.issuer === verified.issuer && grant.resource === verified.resource && !grant.revokedAt
		);
		// An address the IdP hands to somebody else must not inherit the connection.
		if (live && live.subject !== verified.subject) {
			throw new OAuthError('access_denied', SUBJECT_DIFFERS);
		}
		// Only live grants pin: an older revoked one may have no way to be lifted on the Agents page.
		const pinned = grants.some(
			(grant) =>
				grant.issuer === verified.issuer &&
				grant.subject !== null &&
				grant.subject !== verified.subject &&
				!grant.revokedAt
		);
		if (pinned) throw new OAuthError('access_denied', SUBJECT_DIFFERS);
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
					// Not `now()`, the transaction's start: the newest grant must be the last to commit.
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
				// Unreachable while the person's lock serialises exchanges; the unique index is the
				// backstop.
				const [raced] = await tx
					.select({ id: oauthGrant.id, subject: oauthGrant.subject })
					.from(oauthGrant)
					.where(and(identity, isNull(oauthGrant.revokedAt)))
					.for('no key update');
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
