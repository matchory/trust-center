import { and, desc, eq, isNull, or, gt, sql } from 'drizzle-orm';
import { apiToken } from '../db/schema';
import { recordEvent } from '../audit';
import { digestsMatch, mintToken, parseToken, tokenDigest } from './token-format';
import type { ApiCapability } from '../../api-types';
import type { Db } from '../db';

export interface ResolvedToken {
	id: string;
	name: string;
	capabilities: ApiCapability[];
}

export interface AdminTokenRow {
	id: string;
	name: string;
	capabilities: ApiCapability[];
	createdAt: Date;
	expiresAt: Date | null;
	revokedAt: Date | null;
	lastUsedAt: Date | null;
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
	}
): Promise<{ id: string; token: string }> {
	const { token, lookup, digest } = mintToken();

	const [row] = await db
		.insert(apiToken)
		.values({
			name: input.name,
			lookup,
			tokenHash: digest,
			capabilities: input.capabilities,
			createdBy: input.staffId,
			expiresAt: input.expiresAt
		})
		.returning({ id: apiToken.id });
	if (!row) throw new Error('failed to create api token');

	await recordEvent(db, {
		action: 'api_token.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: row.id,
		// The name and capabilities, never the credential or its digest: `meta`
		// is published by `activity:read` (spec §7.2).
		meta: { name: input.name, capabilities: input.capabilities }
	});

	return { id: row.id, token };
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

export async function listTokens(db: Db): Promise<AdminTokenRow[]> {
	const rows = await db
		.select({
			id: apiToken.id,
			name: apiToken.name,
			capabilities: apiToken.capabilities,
			createdAt: apiToken.createdAt,
			expiresAt: apiToken.expiresAt,
			revokedAt: apiToken.revokedAt,
			lastUsedAt: apiToken.lastUsedAt
		})
		.from(apiToken)
		.orderBy(desc(apiToken.createdAt));

	return rows.map((row) => ({ ...row, capabilities: row.capabilities as ApiCapability[] }));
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

	return {
		id: row.id,
		name: row.name,
		capabilities: row.capabilities as ApiCapability[]
	};
}

/**
 * Coarsened to five minutes (spec §3.5). One statement with the window in the
 * predicate: a read-then-write would be two round trips and would still race.
 */
export async function touchToken(db: Db, id: string): Promise<void> {
	await db.execute(sql`
		UPDATE api_token
		SET last_used_at = now()
		WHERE id = ${id}
		  AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')
	`);
}
