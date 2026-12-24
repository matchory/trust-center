import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { newSecret, safeEqual, tokenDigest } from '../crypto/token';
import type { Db } from '../db';
import { oauthClient, oauthGrant, oauthRegisteredClient, staffUser } from '../db/schema';
import { limiterAddress } from '../http/client-ip';
import { consumeRateLimit, rateLimitKey, refundRateLimit } from '../ratelimit';
import { parseBasic } from '../service-principals/client-auth';
import { OAuthError } from './errors';
import { revokeGrant } from './grants';

const ID_PREFIX = 'tcagent_';
const SECRET_PREFIX = 'tcs_';

export const REGISTERED_NAME_MAX = 80;
export const REGISTERED_REDIRECT_MAX = 512;

const AUTH_LIMIT = 10;
const AUTH_WINDOW_S = 300;

/** A metadata document's client id is an https URL, so the two kinds cannot be confused. */
export function isRegisteredClientId(clientId: string): boolean {
	return clientId.startsWith(ID_PREFIX);
}

/** Null unless it is a plain https address. Kept as written: the client's own must equal it. */
export function registeredRedirect(value: string): string | null {
	if (value.length > REGISTERED_REDIRECT_MAX) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
		return value;
	} catch {
		return null;
	}
}

export interface RegisteredClientRow {
	id: string;
	clientId: string;
	name: string;
	redirectUri: string | null;
	createdAt: Date;
	secretSetAt: Date;
	liveGrants: number;
}

export async function listRegisteredClients(db: Db): Promise<RegisteredClientRow[]> {
	return db
		.select({
			id: oauthRegisteredClient.id,
			clientId: oauthClient.clientIdUrl,
			name: oauthRegisteredClient.name,
			redirectUri: oauthRegisteredClient.redirectUri,
			createdAt: oauthRegisteredClient.createdAt,
			secretSetAt: oauthRegisteredClient.secretSetAt,
			liveGrants: sql<number>`(
				SELECT count(*)::int FROM ${oauthGrant}
				WHERE ${oauthGrant.clientId} = ${oauthRegisteredClient.clientId}
				  AND ${oauthGrant.revokedAt} IS NULL
			)`
		})
		.from(oauthRegisteredClient)
		.innerJoin(oauthClient, eq(oauthClient.id, oauthRegisteredClient.clientId))
		.where(isNull(oauthRegisteredClient.deletedAt))
		.orderBy(asc(oauthRegisteredClient.createdAt), asc(oauthRegisteredClient.id));
}

export interface RegisteredSecret {
	id: string;
	clientId: string;
	name: string;
	secret: string;
}

export async function registerClient(
	db: Db,
	input: { name: string; redirectUri: string | null; staffId: string; ip?: string; now?: Date }
): Promise<RegisteredSecret> {
	const now = input.now ?? new Date();
	const clientId = ID_PREFIX + randomBytes(16).toString('base64url');
	const secret = newSecret(SECRET_PREFIX);
	const host = hostOf(input.redirectUri);
	return db.transaction(async (tx) => {
		const [client] = await tx
			.insert(oauthClient)
			.values({
				clientIdUrl: clientId,
				host,
				metadata: metadataOf(clientId, input.name, input.redirectUri),
				fetchedAt: now,
				cacheUntil: now
			})
			.returning({ id: oauthClient.id });
		const [row] = await tx
			.insert(oauthRegisteredClient)
			.values({
				clientId: client!.id,
				name: input.name,
				redirectUri: input.redirectUri,
				secretHash: tokenDigest(secret),
				createdByStaffId: input.staffId,
				createdAt: now,
				secretSetAt: now
			})
			.returning({ id: oauthRegisteredClient.id });
		await recordEvent(tx, {
			action: 'oauth_client.registered',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'oauth_client',
			subjectId: row!.id,
			ip: input.ip,
			meta: { name: input.name, clientHost: host }
		});
		return { id: row!.id, clientId, name: input.name, secret };
	});
}

const hostOf = (redirectUri: string | null) => (redirectUri ? new URL(redirectUri).host : '');

const metadataOf = (clientId: string, name: string, redirectUri: string | null) => ({
	client_id: clientId,
	client_name: name,
	redirect_uris: redirectUri ? [redirectUri] : []
});

/**
 * Where the code is sent. A change ends the connections made through the earlier address: the
 * people who approved them were shown that one.
 */
export async function setClientRedirect(
	db: Db,
	input: { id: string; redirectUri: string; staffId: string; ip?: string; now?: Date }
): Promise<boolean> {
	const now = input.now ?? new Date();
	const host = hostOf(input.redirectUri);
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		await lockPerson(tx, input.staffId);
		const [row] = await tx
			.select({
				clientId: oauthRegisteredClient.clientId,
				name: oauthRegisteredClient.name,
				redirectUri: oauthRegisteredClient.redirectUri
			})
			.from(oauthRegisteredClient)
			.where(and(eq(oauthRegisteredClient.id, input.id), isNull(oauthRegisteredClient.deletedAt)))
			.for('update');
		if (!row) return false;
		if (row.redirectUri === input.redirectUri) return true;

		await tx
			.update(oauthRegisteredClient)
			.set({ redirectUri: input.redirectUri })
			.where(eq(oauthRegisteredClient.id, input.id));
		const [client] = await tx
			.update(oauthClient)
			.set({ host })
			.where(eq(oauthClient.id, row.clientId))
			.returning({ clientId: oauthClient.clientIdUrl });
		await tx
			.update(oauthClient)
			.set({ metadata: metadataOf(client!.clientId, row.name, input.redirectUri) })
			.where(eq(oauthClient.id, row.clientId));
		await recordEvent(tx, {
			action: 'oauth_client.redirect_set',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'oauth_client',
			subjectId: input.id,
			ip: input.ip,
			meta: { name: row.name, clientHost: host }
		});
		await revokeClientGrants(tx, row.clientId, {
			staffId: input.staffId,
			reason: 'client_changed',
			now
		});
		return true;
	});
}

// Before the client's row, as an approval locks: a revocation needs this lock too, and taking it
// last could deadlock.
async function lockPerson(tx: Db, staffId: string): Promise<void> {
	await tx
		.select({ id: staffUser.id })
		.from(staffUser)
		.where(eq(staffUser.id, staffId))
		.for('key share');
}

async function revokeClientGrants(
	tx: Db,
	clientId: string,
	input: { staffId: string; reason: string; now: Date }
): Promise<void> {
	const grants = await tx
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(and(eq(oauthGrant.clientId, clientId), isNull(oauthGrant.revokedAt)))
		.orderBy(asc(oauthGrant.id));
	for (const grant of grants) {
		await revokeGrant(tx, {
			grantId: grant.id,
			byStaffId: input.staffId,
			reason: input.reason,
			now: input.now
		});
	}
}

/** The earlier secret stops at once: the vendor's console holds one at a time. */
export async function replaceClientSecret(
	db: Db,
	input: { id: string; staffId: string; ip?: string; now?: Date }
): Promise<RegisteredSecret | null> {
	const secret = newSecret(SECRET_PREFIX);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(oauthRegisteredClient)
			.set({ secretHash: tokenDigest(secret), secretSetAt: input.now ?? new Date() })
			.where(and(eq(oauthRegisteredClient.id, input.id), isNull(oauthRegisteredClient.deletedAt)))
			.returning({ clientId: oauthRegisteredClient.clientId, name: oauthRegisteredClient.name });
		if (!row) return null;
		const [client] = await tx
			.select({ clientId: oauthClient.clientIdUrl, host: oauthClient.host })
			.from(oauthClient)
			.where(eq(oauthClient.id, row.clientId));
		await recordEvent(tx, {
			action: 'oauth_client.secret_replaced',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'oauth_client',
			subjectId: input.id,
			ip: input.ip,
			meta: { name: row.name, clientHost: client!.host }
		});
		return { id: input.id, clientId: client!.clientId, name: row.name, secret };
	});
}

/** Ends every connection made through it. The rows stay: grants and the audit log name them. */
export async function deleteRegisteredClient(
	db: Db,
	input: { id: string; staffId: string; ip?: string; now?: Date }
): Promise<boolean> {
	const now = input.now ?? new Date();
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		await lockPerson(tx, input.staffId);
		const [row] = await tx
			.update(oauthRegisteredClient)
			.set({ deletedAt: now, secretHash: null })
			.where(and(eq(oauthRegisteredClient.id, input.id), isNull(oauthRegisteredClient.deletedAt)))
			.returning({ clientId: oauthRegisteredClient.clientId, name: oauthRegisteredClient.name });
		if (!row) return false;

		const [client] = await tx
			.select({ host: oauthClient.host })
			.from(oauthClient)
			.where(eq(oauthClient.id, row.clientId));
		await recordEvent(tx, {
			action: 'oauth_client.deleted',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'oauth_client',
			subjectId: input.id,
			ip: input.ip,
			meta: { name: row.name, clientHost: client!.host }
		});
		await revokeClientGrants(tx, row.clientId, {
			staffId: input.staffId,
			reason: 'client_deleted',
			now
		});
		return true;
	});
}

export interface PresentedClient {
	clientId: string | null;
	authorization: string | null;
	clientSecret: string | null;
	ip?: string;
}

/**
 * The id a token request names. HTTP Basic counts only for a registered client: a public one is
 * named by the body, whatever header it or a proxy sent.
 */
export function claimedClientId(input: PresentedClient): string | null {
	if (input.authorization !== null && /^basic /i.test(input.authorization)) {
		const named = parseBasic(input.authorization)?.clientId;
		if (named !== undefined && isRegisteredClientId(named)) return named;
	}
	return input.clientId;
}

// For the log only: every `invalid_client` gets the same body.
function refuse(description: string): never {
	throw new OAuthError('invalid_client', description);
}

export async function authenticateRegisteredClient(
	db: Db,
	input: PresentedClient
): Promise<string> {
	const basic =
		input.authorization !== null && /^basic /i.test(input.authorization)
			? parseBasic(input.authorization)
			: undefined;
	if (basic !== undefined && input.clientSecret !== null) {
		throw new OAuthError('invalid_request', 'more than one client authentication');
	}
	const clientId = basic ? basic.clientId : input.clientId;
	const secret = basic ? basic.secret : input.clientSecret;

	// By address only: the client id is in every authorization URL, so a count on it would let
	// anyone who has seen one lock the client out.
	const attempts = {
		key: rateLimitKey('rc-auth:ip', limiterAddress(input.ip ?? null)),
		windowSeconds: AUTH_WINDOW_S
	};
	if (!(await consumeRateLimit(db, { ...attempts, limit: AUTH_LIMIT })).allowed) {
		refuse('throttled');
	}

	if (basic === null) refuse('malformed client authentication');
	if (!clientId || !secret) refuse('no client secret');
	if (input.clientId !== null && input.clientId !== clientId) {
		refuse('client_id differs from the authenticated client');
	}

	const [row] = await db
		.select({ secretHash: oauthRegisteredClient.secretHash })
		.from(oauthRegisteredClient)
		.innerJoin(oauthClient, eq(oauthClient.id, oauthRegisteredClient.clientId))
		.where(and(eq(oauthClient.clientIdUrl, clientId), isNull(oauthRegisteredClient.deletedAt)));
	// Compared even for an unknown client, so the answer takes as long either way.
	const matches = safeEqual(tokenDigest(secret), row?.secretHash ?? tokenDigest(''));
	if (!row?.secretHash || !matches) refuse('wrong client secret');
	await refundRateLimit(db, { ...attempts, cost: 1 });
	return clientId;
}
