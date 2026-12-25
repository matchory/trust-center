import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { localizePath } from '../../i18n/locale';
import { newSecret, tokenDigest } from '../crypto/token';
import { magicLink } from '../db/schema';
import type { MagicLinkPurpose } from '../db/schema';
import type { Db } from '../db';

export async function issueMagicLink(
	db: Db,
	input: {
		purpose: MagicLinkPurpose;
		ttlMinutes: number;
		requesterId?: string;
		requestId?: string;
	}
): Promise<{ token: string; expiresAt: Date }> {
	const token = newSecret();
	const expiresAt = new Date(Date.now() + input.ttlMinutes * 60 * 1000);

	await db.insert(magicLink).values({
		tokenHash: tokenDigest(token),
		purpose: input.purpose,
		requesterId: input.requesterId ?? null,
		requestId: input.requestId ?? null,
		expiresAt
	});

	return { token, expiresAt };
}

/** The purpose is for the page's wording only: `consumeMagicLink` matches on the stored one. */
export function magicLinkUrl(
	baseUrl: string,
	locale: string,
	link: { token: string; purpose: MagicLinkPurpose }
): string {
	return `${baseUrl}${localizePath(
		`/access/verify?token=${encodeURIComponent(link.token)}&purpose=${link.purpose}`,
		locale
	)}`;
}

/** Reads without spending or locking, so that the person's row can be locked before the link's. */
export async function signInLinkOwner(db: Db, token: string): Promise<string | null> {
	const [row] = await db
		.select({ requesterId: magicLink.requesterId })
		.from(magicLink)
		.where(and(eq(magicLink.tokenHash, tokenDigest(token)), eq(magicLink.purpose, 'sign_in')));

	return row?.requesterId ?? null;
}

/** One conditional UPDATE: SELECT-then-UPDATE would let two requests consume the same token. */
export async function consumeMagicLink(
	db: Db,
	token: string,
	purpose: MagicLinkPurpose
): Promise<{ magicLinkId: string; requesterId: string | null; requestId: string | null } | null> {
	const [row] = await db
		.update(magicLink)
		.set({ consumedAt: sql`now()` })
		.where(
			and(
				eq(magicLink.tokenHash, tokenDigest(token)),
				eq(magicLink.purpose, purpose),
				isNull(magicLink.consumedAt),
				gt(magicLink.expiresAt, sql`now()`)
			)
		)
		.returning({
			magicLinkId: magicLink.id,
			requesterId: magicLink.requesterId,
			requestId: magicLink.requestId
		});

	return row ?? null;
}
