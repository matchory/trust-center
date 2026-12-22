import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { closedByErasure } from '../access/erasure';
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

/** Scoped here so public pages stay cookie-free; a `__Host-` prefix would require `Path=/`. */
export function accessCookiePath(locale: string): string {
	return `/${locale}/access`;
}

/** For setting and deleting: a browser ignores a delete of a `__Secure-` cookie without `Secure`. */
export function requesterCookieOptions(locale: string) {
	return {
		path: accessCookiePath(locale),
		httpOnly: true,
		sameSite: 'lax',
		secure: true
	} as const;
}

export type Requester = typeof requester.$inferSelect;

/** Duplicated from the staff session on purpose: a requester must never validate as staff. */
function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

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
			// `firstSeenAt` is left out: it records the first verification.
			set: { name: input.name.trim(), company: input.company.trim(), locale: input.locale }
		})
		.returning();

	if (!row) throw new Error('failed to upsert requester');
	return row;
}

/** An existing row is returned untouched: an operator's guess must not replace what the person typed. */
export async function findOrCreateInvitedRequester(
	db: Db,
	input: { email: string; name: string; company: string; locale: string }
): Promise<Requester> {
	const email = input.email.trim().toLowerCase();

	// Insert first: two concurrent invitations would otherwise collide on the unique address.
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

/** The caller must answer `null` the same way, or it reveals which addresses are known. */
export async function requestSignInLink(
	db: Db,
	input: { email: string; ttlMinutes: number; ip: string | null; ua: string | null }
): Promise<{ token: string; expiresAt: Date; requesterId: string; locale: string } | null> {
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
		// `system`: nobody has proven control of the mailbox yet.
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
	// Checked here too, so this does not depend on the purge having revoked the sessions.
	if (row.requester.purgedAt !== null) return null;

	return { requester: row.requester, expiresAt: row.session.expiresAt };
}

export async function revokeRequesterSession(db: Db, token: string): Promise<void> {
	await db
		.update(requesterSession)
		.set({ revokedAt: new Date() })
		.where(eq(requesterSession.tokenHash, hashToken(token)));
}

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
		closedByErasure: boolean;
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
				decidedByStaffId: accessRequest.decidedByStaffId,
				closedByErasure
			})
			.from(accessRequest)
			.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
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

/** Holds the person's row `FOR SHARE`; a purge takes it `FOR UPDATE`, so the two never overlap. */
export async function unlessPurged<T>(
	db: Db,
	requesterId: string,
	body: (tx: Db) => Promise<T>
): Promise<T | null> {
	return db.transaction(async (tx) => {
		const [person] = await tx
			.select({ id: requester.id })
			.from(requester)
			.where(and(eq(requester.id, requesterId), isNull(requester.purgedAt)))
			.for('share');
		return person ? body(tx) : null;
	});
}
