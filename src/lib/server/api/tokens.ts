import { and, asc, desc, eq, inArray, isNull, lt, or, gt, sql } from 'drizzle-orm';
import { apiToken, apiTokenLabel, label } from '../db/schema';
import { groupByKey } from '../collections';
import { recordEvent } from '../audit';
import { digestsMatch, mintToken, parseToken, tokenDigest } from './token-format';
import type { ApiCapability } from '../../api-types';
import type { Db } from '../db';

export interface ResolvedToken {
	id: string;
	name: string;
	capabilities: ApiCapability[];
}

/**
 * Returns the credential exactly once. Nothing stores it and no later call can
 * produce it again (spec §3.2) — a caller that loses it mints a new one.
 */
export async function createToken(
	db: Db,
	input: {
		name: string;
		capabilities: ApiCapability[];
		expiresAt: Date | null;
		staffId: string;
		/** Which labels this token may assert (spec §5.3). Empty asserts nothing. */
		labelIds: string[];
	}
): Promise<{ id: string; token: string }> {
	const { token, lookup } = mintToken();

	// A transaction, unlike D1's single insert: a token row without its
	// authority is a credential whose scope is wrong rather than absent, and
	// spec §12.2 leans on that scope. The audit event stays outside, which is
	// the pattern `admin/actions.ts` and `delivery/serve.ts` already use.
	const id = await db.transaction(async (tx) => {
		const [row] = await tx
			.insert(apiToken)
			.values({
				name: input.name,
				lookup,
				tokenHash: tokenDigest(token),
				capabilities: input.capabilities,
				createdBy: input.staffId,
				expiresAt: input.expiresAt
			})
			.returning({ id: apiToken.id });

		if (!row) throw new Error('failed to create token');

		if (input.labelIds.length > 0) {
			await tx
				.insert(apiTokenLabel)
				.values(input.labelIds.map((labelId) => ({ tokenId: row.id, labelId })));
		}

		return row.id;
	});

	await recordEvent(db, {
		action: 'api_token.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: id,
		// The name, the capabilities and the label authority — never the
		// credential (spec §3.2), and never the digest.
		meta: { name: input.name, capabilities: input.capabilities, labelIds: input.labelIds }
	});

	return { id, token };
}

/**
 * The labels this token may assert. Read by the facts routes only: it is not
 * part of `resolveToken`, which runs on every authenticated call including
 * every `activity:read` poll and does not need it.
 */
export async function tokenLabelIds(db: Db, tokenId: string): Promise<string[]> {
	const rows = await db
		.select({ labelId: apiTokenLabel.labelId })
		.from(apiTokenLabel)
		.where(eq(apiTokenLabel.tokenId, tokenId));

	return rows.map((row) => row.labelId);
}

export async function revokeToken(db: Db, input: { id: string; staffId: string }): Promise<void> {
	const [row] = await db
		.update(apiToken)
		.set({ revokedAt: new Date() })
		.where(and(eq(apiToken.id, input.id), isNull(apiToken.revokedAt)))
		.returning({ id: apiToken.id });

	// The WHERE clause already makes the update idempotent; this guard keeps
	// the *narration* idempotent too. The log is append-only and cannot be
	// corrected, so recording an event for a call that transitioned nothing —
	// a stale id, a double form-submit against an already-revoked token —
	// would be permanent noise in a compliance record.
	if (!row) return;

	await recordEvent(db, {
		action: 'api_token.revoked',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: input.id
	});
}

/** Inferred, not annotated: a hand-written row type is a second column list
 *  that drifts from the projection below without failing anything. */
export async function listTokens(db: Db) {
	const rows = await db
		.select({
			id: apiToken.id,
			name: apiToken.name,
			// The public half of the token, which A8 shows as a PREFIX column: it is
			// the only part of a credential that survives creation, so it is the only
			// way an operator ties a log line or a rate-limit entry back to a row
			// here. Safe to render — verification needs the secret half too, and
			// `verifyToken` hashes the whole presented string.
			lookup: apiToken.lookup,
			capabilities: apiToken.capabilities,
			createdAt: apiToken.createdAt,
			expiresAt: apiToken.expiresAt,
			revokedAt: apiToken.revokedAt,
			lastUsedAt: apiToken.lastUsedAt
		})
		.from(apiToken)
		.orderBy(desc(apiToken.createdAt));

	if (rows.length === 0) return [];

	// One query for every token's labels, not one per token — the same shape
	// `listRules` uses for rule tiers.
	const labelRows = await db
		.select({ tokenId: apiTokenLabel.tokenId, key: label.key })
		.from(apiTokenLabel)
		.innerJoin(label, eq(label.id, apiTokenLabel.labelId))
		.where(
			inArray(
				apiTokenLabel.tokenId,
				rows.map((row) => row.id)
			)
		)
		.orderBy(asc(label.key));

	const byToken = groupByKey(labelRows, (row) => row.tokenId);

	return rows.map((row) => ({
		...row,
		labels: (byToken.get(row.id) ?? []).map((entry) => entry.key)
	}));
}

/**
 * Null for every rejection — unknown, forged, revoked or expired — because a
 * caller learns only that the credential did not work. Distinguishing "revoked"
 * from "never existed" tells an attacker which lookups are real.
 */
export async function resolveToken(db: Db, presented: string): Promise<ResolvedToken | null> {
	const parsed = parseToken(presented);
	if (!parsed) return null;

	const [row] = await db
		.select({
			id: apiToken.id,
			name: apiToken.name,
			capabilities: apiToken.capabilities,
			tokenHash: apiToken.tokenHash
		})
		.from(apiToken)
		.where(
			and(
				eq(apiToken.lookup, parsed.lookup),
				isNull(apiToken.revokedAt),
				or(isNull(apiToken.expiresAt), gt(apiToken.expiresAt, sql`now()`))
			)
		);

	// Hash unconditionally rather than after a null check, so an unknown lookup
	// and a wrong secret cost the same.
	const digest = tokenDigest(presented);
	if (!row || !digestsMatch(digest, row.tokenHash)) return null;

	return { id: row.id, name: row.name, capabilities: row.capabilities };
}

/**
 * Coarsened to five minutes (spec §3.5). One statement with the window in the
 * predicate: a read-then-write would be two round trips and would still race.
 */
export async function touchToken(db: Db, id: string): Promise<void> {
	await db
		.update(apiToken)
		.set({ lastUsedAt: sql`now()` })
		.where(
			and(
				eq(apiToken.id, id),
				or(isNull(apiToken.lastUsedAt), lt(apiToken.lastUsedAt, sql`now() - interval '5 minutes'`))
			)
		);
}
