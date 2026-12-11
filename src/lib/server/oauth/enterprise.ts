import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthAssertionJti, oauthGrant, staffUser } from '../db/schema';
import { CLAUDE_CLIENT_ID, verifyAssertion } from './assertion';
import { agentResources } from './authorize';
import { resolveClient, type GuardedFetchOptions } from './clients';
import { OAuthError } from './errors';
import { agentSignInRefusal, issueAccessToken, type AccessTokenResponse } from './tokens';

interface ExchangeInput {
	assertion: string;
	clientIdUrl: string;
	resource?: string;
	now?: Date;
	/** Tests: key and client-document fetching. */
	keys?: Parameters<typeof verifyAssertion>[1]['keys'];
	clientFetch?: GuardedFetchOptions;
	/** Default `getConfig().mcp`; tests pass them, as config is read once per process. */
	trustedIssuers?: string[];
	emailDomains?: string[];
	agentSignInMaxAgeDays?: number;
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
	try {
		return await exchange(db, input);
	} catch (error) {
		if (error instanceof OAuthError) {
			console.warn(
				JSON.stringify({
					level: 'warn',
					scope: 'oauth',
					issuer: claimedIssuer(input.assertion),
					message: error.description
				})
			);
		}
		throw error;
	}
}

/** The `iss` an assertion claims, for the log; unverified, and absent if it does not decode. */
function claimedIssuer(assertion: string): string | undefined {
	try {
		const { iss } = decodeJwt(assertion);
		return typeof iss === 'string' ? iss : undefined;
	} catch {
		return undefined;
	}
}

async function exchange(db: Db, input: ExchangeInput): Promise<AccessTokenResponse> {
	const now = input.now ?? new Date();
	const mcp = getConfig().mcp;

	// Before the assertion is read: this grant is Claude's alone, and a request
	// naming any other client must not make the server fetch keys for it.
	if (input.clientIdUrl !== CLAUDE_CLIENT_ID) {
		throw new OAuthError('invalid_client', 'this grant is only for Claude');
	}

	const verified = await verifyAssertion(input.assertion, {
		clientIdUrl: input.clientIdUrl,
		resource: input.resource,
		trustedIssuers: input.trustedIssuers ?? mcp.trustedIssuers,
		audience: getConfig().baseUrl,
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
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(sql`lower(${staffUser.email}) = lower(${verified.email})`)
		.limit(2);
	if (people.length !== 1) throw new OAuthError('access_denied', 'no single person has this email');
	const staffId = people[0]!.id;

	const refusal = await agentSignInRefusal(
		db,
		staffId,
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
		// First, and in this transaction: the same assertion presented twice at
		// once waits here on the other's uncommitted row and finds it spent, and
		// an exchange that fails later leaves its id unspent.
		const spent = await tx
			.insert(oauthAssertionJti)
			.values({ issuer: verified.issuer, jti: verified.jti, expiresAt: verified.expiresAt })
			.onConflictDoNothing()
			.returning({ jti: oauthAssertionJti.jti });
		if (spent.length === 0) throw new OAuthError('invalid_grant', 'assertion already used');

		const identity = and(
			eq(oauthGrant.staffUserId, staffId),
			eq(oauthGrant.clientId, client.id),
			eq(oauthGrant.resource, verified.resource),
			eq(oauthGrant.issuer, verified.issuer)
		);
		// Revocation sticks (spec §Revocation sticks): the latest issuer grant,
		// read here and locked, not before the transaction. Read earlier, a
		// revocation landing in between would leave no live grant to reuse and
		// this exchange would mint a fresh one, undoing it. Locked, a revocation
		// either commits first and is seen (Postgres re-reads a locked row's
		// newest version), or waits and ends the grant this token belongs to.
		// Consent grants (null issuer) are outside it: revoking one is about the
		// consent, not about what the organisation's Claude may do.
		const [latest] = await tx
			.select({
				id: oauthGrant.id,
				revokedAt: oauthGrant.revokedAt,
				reallowedAt: oauthGrant.reallowedAt
			})
			.from(oauthGrant)
			.where(identity)
			.orderBy(desc(oauthGrant.createdAt), desc(oauthGrant.id))
			.limit(1)
			.for('no key update');
		if (latest?.revokedAt && !latest.reallowedAt) {
			throw new OAuthError('access_denied', 'revoked in the trust center');
		}

		let grantId = latest && !latest.revokedAt ? latest.id : undefined;
		if (!grantId) {
			// Two first exchanges at once both find nothing to lock; the live-grant
			// index makes the second insert wait for the first and then do nothing.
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
					meta: { clientHost: client.host, resource: verified.resource, issuer: verified.issuer }
				});
			} else {
				// The racing exchange's grant, committed by now.
				const [live] = await tx
					.select({ id: oauthGrant.id })
					.from(oauthGrant)
					.where(and(identity, isNull(oauthGrant.revokedAt)))
					.for('no key update');
				// Revoked in the moment between its commit and this read.
				if (!live) throw new OAuthError('access_denied', 'revoked in the trust center');
				grantId = live.id;
			}
		}

		return issueAccessToken(tx, grantId, now);
	});
}
