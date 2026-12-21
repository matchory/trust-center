import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { grantState } from '../access/grants';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessRequest,
	accessRequestDocument,
	accessRequestTier,
	requester,
	requesterSession
} from '../db/schema';
import type { AccessRequestStatus, ScopeTier } from '../../access-types';
import type { GrantState } from '../../nda-types';
import { recordEvent } from '../audit';
import { issueMagicLink } from './magic-link';
import type { Db } from '../db';

export const REQUESTER_SESSION_COOKIE = '__Secure-tc_requester_session';

/**
 * The gated subtree the requester cookie is scoped to. Scoping it here rather
 * than at `Path=/` is what keeps the public portal provably cookie-free and
 * unconditionally cacheable — and it is why this cookie carries the `__Secure-`
 * prefix rather than `__Host-`, which would mandate `Path=/`.
 */
export function accessCookiePath(locale: string): string {
	return `/${locale}/access`;
}

/**
 * The attributes the requester cookie is set with and — just as importantly —
 * deleted with. A browser rejects any `Set-Cookie` for a `__Secure-` prefixed
 * name that omits `Secure`, deletions included, so a delete that drops the
 * attribute silently leaves the session cookie in place. Kept in one function
 * so the two can never drift.
 *
 * `secure: true` is why this works on `http://localhost` but not on a
 * plain-HTTP deployment: browsers treat localhost as a trustworthy origin.
 */
export function requesterCookieOptions(locale: string) {
	return {
		path: accessCookiePath(locale),
		httpOnly: true,
		sameSite: 'lax',
		secure: true
	} as const;
}

export type Requester = typeof requester.$inferSelect;

/**
 * Same construction as the staff session's, deliberately duplicated rather than
 * shared: spec §6.3 keeps the two identity models strictly separate, and a
 * shared helper is the seam along which a requester eventually validates as
 * staff. A few lines is a cheaper price than that risk.
 */
function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/** The domain a rule is matched against. Everything after the last `@`. */
export function domainOf(email: string): string {
	return email.toLowerCase().split('@').pop() ?? '';
}

export async function upsertRequester(
	db: Db,
	input: { email: string; name: string; company: string; locale: string }
): Promise<Requester> {
	const email = input.email.trim().toLowerCase();

	const [row] = await db
		.insert(requester)
		.values({
			email,
			name: input.name.trim(),
			company: input.company.trim(),
			companyDomain: domainOf(email),
			locale: input.locale
		})
		.onConflictDoUpdate({
			target: requester.email,
			// firstSeenAt is deliberately absent: it records the first
			// verification, and a returning prospect must not reset it. `locale`
			// IS refreshed — the language someone used most recently is the better
			// guess for the next mail we send them.
			set: { name: input.name.trim(), company: input.company.trim(), locale: input.locale }
		})
		.returning();

	if (!row) throw new Error('failed to upsert requester');
	return row;
}

/**
 * The identity an *invitation* names (spec §9.4's reverse direction). Verified
 * identities are `upsertRequester`'s business; this one is not verified yet, and
 * the difference is the whole reason it is a second function.
 *
 * Verification is what creates a requester (§9.2), so that nobody can request
 * access as somebody else. An invite inverts that: a staff member asserts the
 * address, and the row therefore exists before anybody has proven control of the
 * mailbox. What still holds the line is that **a requester session only ever
 * comes from consuming a magic link** — `createRequesterSession` is called from
 * the verify route and nowhere else — so an invited requester who never follows
 * their link has an identity and no way to exercise anything. `firstSeenAt` on
 * such a row records the invitation rather than a verification, which is why
 * this is not simply `upsertRequester` with a different caller.
 *
 * An existing row is returned **untouched**. `upsertRequester` refreshes name,
 * company and locale because the person themselves just typed them; here they
 * were typed by an operator, and overwriting a self-declared identity with a
 * third party's guess is a silent correction of the wrong record.
 */
export async function findOrCreateInvitedRequester(
	db: Db,
	input: { email: string; name: string; company: string; locale: string }
): Promise<Requester> {
	const email = input.email.trim().toLowerCase();

	// Insert first rather than select-then-insert: two operators inviting the
	// same address concurrently would both find nothing and one would get a
	// unique violation.
	const [inserted] = await db
		.insert(requester)
		.values({
			email,
			name: input.name.trim(),
			company: input.company.trim(),
			companyDomain: domainOf(email),
			locale: input.locale
		})
		.onConflictDoNothing({ target: requester.email })
		.returning();

	if (inserted) return inserted;

	const [existing] = await db.select().from(requester).where(eq(requester.email, email)).limit(1);
	if (!existing) throw new Error('failed to resolve invited requester');

	return existing;
}

/**
 * The self-service way back in for a requester whose session has lapsed
 * (spec §9.9). Issues nothing but an identity link: a `sign_in` token mints no
 * grant and evaluates no rule, so this cannot widen anyone's access — it only
 * restores the ability to see what they already hold.
 *
 * Returns `null` for an address it does not know, and the caller must answer
 * the same either way. §9.1's enumeration resistance is a property of the
 * *response*, not of this function, but it rests on this one: an unknown
 * address writes no row and records no event, so there is nothing to observe
 * afterwards either.
 *
 * The mail goes in the requester's stored locale rather than the one browsing:
 * it is a preference they set when they last identified themselves, and it
 * keeps this mail consistent with the approval and expiry mails, which read the
 * same column.
 */
export async function requestSignInLink(
	db: Db,
	input: { email: string; ttlMinutes: number; ip: string | null; ua: string | null }
): Promise<{ token: string; expiresAt: Date; requesterId: string; locale: string } | null> {
	// Lower-cased to match, because `requester.email` is stored lower-cased by
	// `upsertRequester` and carries a UNIQUE constraint on exactly that form.
	const email = input.email.trim().toLowerCase();

	const [row] = await db
		.select({ id: requester.id, locale: requester.locale })
		.from(requester)
		.where(eq(requester.email, email))
		.limit(1);

	if (!row) return null;

	const { token, expiresAt } = await issueMagicLink(db, {
		purpose: 'sign_in',
		ttlMinutes: input.ttlMinutes,
		requesterId: row.id
	});

	await recordEvent(db, {
		// `system`, not `requester`: a lapsed session is not proof of anything,
		// and nobody has proven control of that mailbox yet. Following the link
		// is what does, and that records `requester.signed_in`.
		actor: { type: 'system', id: null },
		action: 'requester.sign_in_requested',
		subjectType: 'requester',
		subjectId: row.id,
		ip: input.ip ?? undefined,
		ua: input.ua ?? undefined
	});

	return { token, expiresAt, requesterId: row.id, locale: row.locale };
}

export async function createRequesterSession(
	db: Db,
	input: { requesterId: string; ttlHours: number; ip?: string | null; ua?: string | null }
): Promise<{ token: string; expiresAt: Date }> {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(Date.now() + input.ttlHours * 60 * 60 * 1000);

	await db.insert(requesterSession).values({
		tokenHash: hashToken(token),
		requesterId: input.requesterId,
		expiresAt,
		ip: input.ip ?? null,
		ua: input.ua ?? null
	});

	return { token, expiresAt };
}

/**
 * Ends the requester's earlier sessions and starts a new one, as a staff
 * sign-in does: signing in again takes access back from a forgotten device.
 */
export async function signInRequester(
	db: Db,
	input: { requesterId: string; ttlHours: number; ip?: string | null; ua?: string | null }
): Promise<{ token: string; expiresAt: Date }> {
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		await revokeAllRequesterSessions(tx, input.requesterId);
		return createRequesterSession(tx, input);
	});
}

export async function validateRequesterSession(
	db: Db,
	token: string
): Promise<{ requester: Requester; expiresAt: Date } | null> {
	const [row] = await db
		.select({ session: requesterSession, requester })
		.from(requesterSession)
		.innerJoin(requester, eq(requesterSession.requesterId, requester.id))
		.where(
			and(eq(requesterSession.tokenHash, hashToken(token)), isNull(requesterSession.revokedAt))
		)
		.limit(1);

	if (!row) return null;
	if (row.session.expiresAt.getTime() <= Date.now()) return null;
	// A purged requester's sessions are revoked by purgeRequester, but check
	// here too: the guard that matters must not depend on a job having run.
	if (row.requester.purgedAt !== null) return null;

	return { requester: row.requester, expiresAt: row.session.expiresAt };
}

export async function revokeRequesterSession(db: Db, token: string): Promise<void> {
	await db
		.update(requesterSession)
		.set({ revokedAt: new Date() })
		.where(eq(requesterSession.tokenHash, hashToken(token)));
}

/** Used by purgeRequester, and by `signInRequester` whenever a requester signs in. */
export async function revokeAllRequesterSessions(db: Db, requesterId: string): Promise<void> {
	await db
		.update(requesterSession)
		.set({ revokedAt: new Date() })
		.where(and(eq(requesterSession.requesterId, requesterId), isNull(requesterSession.revokedAt)));
}

export interface AdminRequesterRow {
	id: string;
	email: string;
	name: string;
	company: string;
	companyDomain: string;
	firstSeenAt: Date;
	purgedAt: Date | null;
	grantCount: number;
}

/**
 * Purged requesters stay listed, shown as purged. Hiding them would make the
 * erasure itself invisible, and the row is the only thing tying their surviving
 * grants and requests to anything at all.
 */
export async function listRequestersForAdmin(db: Db): Promise<AdminRequesterRow[]> {
	const rows = await db
		.select({
			id: requester.id,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain,
			firstSeenAt: requester.firstSeenAt,
			purgedAt: requester.purgedAt,
			grantCount: sql<number>`count(${accessGrant.id})::int`
		})
		.from(requester)
		.leftJoin(accessGrant, eq(accessGrant.requesterId, requester.id))
		.groupBy(requester.id)
		.orderBy(desc(requester.firstSeenAt));

	return rows;
}

/**
 * The most people the invitation form suggests from. A suggestion saves typing
 * a known address; it is not the only way to reach one, so the most recent
 * thousand are enough, and the page stays a few dozen kilobytes however many
 * people have ever asked.
 */
const INVITE_DIRECTORY_LIMIT = 1000;

export interface InviteDirectory {
	/** Known people, most recently seen first, for the address field's suggestions. */
	people: { email: string; name: string; company: string }[];
	/**
	 * A company per domain, for the company field of an address nobody holds
	 * yet. Only a domain whose people all gave the same company has one: on a
	 * free-mail domain they disagree, and a guess there would name the wrong
	 * company with the confidence of a prefilled field.
	 */
	companies: { domain: string; company: string }[];
}

/**
 * What the invitation form offers as the operator types. Purged people are left
 * out: their address is a pseudonym and their company is blank. Shown to an
 * approver as well as to an admin, which widens nothing: every requester came
 * from a request or an invitation, and the request queue and the grants list
 * already show an approver each one's address, name and company.
 */
export async function inviteDirectory(db: Db): Promise<InviteDirectory> {
	const [people, companies] = await Promise.all([
		db
			.select({ email: requester.email, name: requester.name, company: requester.company })
			.from(requester)
			.where(isNull(requester.purgedAt))
			.orderBy(desc(requester.firstSeenAt))
			.limit(INVITE_DIRECTORY_LIMIT),
		db
			.select({
				domain: requester.companyDomain,
				company: sql<string>`min(${requester.company})`
			})
			.from(requester)
			.where(and(isNull(requester.purgedAt), sql`${requester.company} <> ''`))
			.groupBy(requester.companyDomain)
			.having(sql`count(distinct lower(${requester.company})) = 1`)
	]);

	return { people, companies };
}

export interface AdminRequesterDetail extends AdminRequesterRow {
	locale: string;
	notes: string | null;
	requests: {
		id: string;
		status: AccessRequestStatus;
		tiers: ScopeTier[];
		documentCount: number;
		createdAt: Date;
		decidedAt: Date | null;
		decidedByStaffId: string | null;
	}[];
	grants: {
		id: string;
		tiers: ScopeTier[];
		groupIds: string[];
		documentCount: number;
		grantedAt: Date;
		expiresAt: Date | null;
		acceptanceDueAt: Date | null;
		revokedAt: Date | null;
		state: GrantState;
	}[];
}

export async function getRequesterForAdmin(
	db: Db,
	id: string,
	now = new Date()
): Promise<AdminRequesterDetail | null> {
	const [row] = await db.select().from(requester).where(eq(requester.id, id)).limit(1);
	if (!row) return null;

	const [requestRows, grantRows] = await Promise.all([
		db
			.select({
				id: accessRequest.id,
				status: accessRequest.status,
				createdAt: accessRequest.createdAt,
				decidedAt: accessRequest.decidedAt,
				decidedByStaffId: accessRequest.decidedByStaffId
			})
			.from(accessRequest)
			.where(eq(accessRequest.requesterId, id))
			.orderBy(desc(accessRequest.createdAt)),
		db
			.select({
				id: accessGrant.id,
				grantedAt: accessGrant.grantedAt,
				expiresAt: accessGrant.expiresAt,
				acceptanceDueAt: accessGrant.acceptanceDueAt,
				revokedAt: accessGrant.revokedAt
			})
			.from(accessGrant)
			.where(eq(accessGrant.requesterId, id))
			.orderBy(desc(accessGrant.grantedAt))
	]);

	// Every scope set for this page in five queries rather than five per row. A
	// requester with a long history is exactly who this page is opened for.
	// No empty-id guards: `inArray(col, [])` renders as `false`, so a requester
	// with no grants asks five questions that correctly return nothing.
	const requestIds = requestRows.map((request) => request.id);
	const grantIds = grantRows.map((grant) => grant.id);

	const [requestTierRows, requestDocumentRows, grantTierRows, grantGroupRows, grantDocumentRows] =
		await Promise.all([
			db
				.select({ requestId: accessRequestTier.requestId, tier: accessRequestTier.tier })
				.from(accessRequestTier)
				.where(inArray(accessRequestTier.requestId, requestIds))
				.orderBy(asc(accessRequestTier.tier)),
			db
				.select({ requestId: accessRequestDocument.requestId, count: sql<number>`count(*)::int` })
				.from(accessRequestDocument)
				.where(inArray(accessRequestDocument.requestId, requestIds))
				.groupBy(accessRequestDocument.requestId),
			db
				.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
				.from(accessGrantTier)
				.where(inArray(accessGrantTier.grantId, grantIds))
				.orderBy(asc(accessGrantTier.tier)),
			db
				.select({ grantId: accessGrantGroup.grantId, groupId: accessGrantGroup.groupId })
				.from(accessGrantGroup)
				.where(inArray(accessGrantGroup.grantId, grantIds)),
			db
				.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
				.from(accessGrantDocument)
				.where(inArray(accessGrantDocument.grantId, grantIds))
				.groupBy(accessGrantDocument.grantId)
		]);

	const requestTiers = groupByKey(requestTierRows, (row) => row.requestId);
	const grantTiers = groupByKey(grantTierRows, (row) => row.grantId);
	const grantGroups = groupByKey(grantGroupRows, (row) => row.grantId);
	const requestDocuments = new Map(requestDocumentRows.map((row) => [row.requestId, row.count]));
	const grantDocuments = new Map(grantDocumentRows.map((row) => [row.grantId, row.count]));

	const requests = requestRows.map((request) => ({
		...request,
		status: request.status as AccessRequestStatus,
		tiers: (requestTiers.get(request.id) ?? []).map((row) => row.tier as ScopeTier),
		documentCount: requestDocuments.get(request.id) ?? 0
	}));

	const grants = grantRows.map((grant) => ({
		...grant,
		tiers: (grantTiers.get(grant.id) ?? []).map((row) => row.tier as ScopeTier),
		groupIds: (grantGroups.get(grant.id) ?? []).map((row) => row.groupId),
		documentCount: grantDocuments.get(grant.id) ?? 0,
		state: grantState(grant, now)
	}));

	return { ...row, grantCount: grants.length, requests, grants };
}
