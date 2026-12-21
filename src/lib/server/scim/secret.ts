import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { tokenDigest } from '../api/token-format';
import { recordEvent } from '../audit';
import { scimSecret } from '../db/schema';
import type { Db } from '../db';

/** Two, so the secret can be replaced at the IdP without provisioning stopping. */
export const LIVE_SECRET_LIMIT = 2;

/** Returns the secret exactly once: only its SHA-256 is stored. */
export async function createScimSecret(
	db: Db,
	input: { staffId: string }
): Promise<{ id: string; secret: string } | 'limit'> {
	const secret = 'tcsc_' + randomBytes(32).toString('base64url');

	return db.transaction(async (tx) => {
		// There is no parent row to lock, and two creations that each counted one
		// live secret would leave three. The mode conflicts with itself.
		await tx.execute(sql`LOCK TABLE ${scimSecret} IN SHARE ROW EXCLUSIVE MODE`);
		const live = await tx.$count(scimSecret, isNull(scimSecret.revokedAt));
		if (live >= LIVE_SECRET_LIMIT) return 'limit';

		const [row] = await tx
			.insert(scimSecret)
			.values({ secretHash: tokenDigest(secret), createdByStaffId: input.staffId })
			.returning({ id: scimSecret.id });
		await recordEvent(tx, {
			action: 'scim_secret.created',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'scim_secret',
			subjectId: row!.id
		});

		return { id: row!.id, secret };
	});
}

/** True when the secret exists; one already revoked records no second event. */
export async function revokeScimSecret(
	db: Db,
	input: { id: string; staffId: string }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(scimSecret)
			.set({ revokedAt: new Date() })
			.where(and(eq(scimSecret.id, input.id), isNull(scimSecret.revokedAt)))
			.returning({ id: scimSecret.id });
		if (!row) return (await tx.$count(scimSecret, eq(scimSecret.id, input.id))) > 0;

		await recordEvent(tx, {
			action: 'scim_secret.revoked',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'scim_secret',
			subjectId: input.id
		});
		return true;
	});
}

/** Named columns, so the digest never reaches a page. */
export async function listScimSecrets(db: Db) {
	return db
		.select({
			id: scimSecret.id,
			createdAt: scimSecret.createdAt,
			revokedAt: scimSecret.revokedAt,
			lastUsedAt: scimSecret.lastUsedAt
		})
		.from(scimSecret)
		.orderBy(desc(scimSecret.createdAt));
}

/** The live secret presented, or null for one that is unknown or revoked alike. */
export async function resolveScimSecret(db: Db, presented: string): Promise<{ id: string } | null> {
	const [row] = await db
		.select({ id: scimSecret.id })
		.from(scimSecret)
		.where(and(eq(scimSecret.secretHash, tokenDigest(presented)), isNull(scimSecret.revokedAt)));
	if (!row) return null;

	// Coarsened to five minutes: a sync cycle is many calls on one row.
	await db
		.update(scimSecret)
		.set({ lastUsedAt: sql`now()` })
		.where(
			and(
				eq(scimSecret.id, row.id),
				or(
					isNull(scimSecret.lastUsedAt),
					lt(scimSecret.lastUsedAt, sql`now() - interval '5 minutes'`)
				)
			)
		);
	return row;
}
