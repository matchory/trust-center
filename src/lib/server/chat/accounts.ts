import { randomInt } from 'node:crypto';
import { and, eq, gt, or, sql } from 'drizzle-orm';
import { localizePath } from '../../i18n/locale';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { tokenDigest } from '../crypto/token';
import { chatAccount, chatLinkCode, staffUser, type ChannelKind } from '../db/schema';
import { removeChatAccounts } from '../auth/chat-access';
import { roleReaches } from '../auth/console-routes';
import { isStaffRole } from '../auth/roles';
import { signInRefusal } from '../oauth/tokens';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import type { Db } from '../db';

/** Who acted, as the chat service vouches for it. */
export interface ChatIdentity {
	kind: ChannelKind;
	tenantId: string;
	userId: string;
}

export interface Decider {
	id: string;
	email: string;
}

export function linkPage(): string {
	const { baseUrl, defaultLocale } = getConfig();
	return `${baseUrl}${localizePath('/admin/chat-account', defaultLocale)}`;
}

const CODE_MINUTES = 5;
// Without the letters and digits that look alike.
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const CODE_LENGTH = 10;
const TRIES = { limit: 10, windowSeconds: 600 };

const normalized = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function createLinkCode(
	db: Db,
	staffId: string
): Promise<{ code: string; minutes: number }> {
	const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join(
		''
	);
	const values = {
		codeHash: tokenDigest(code),
		expiresAt: sql`now() + make_interval(mins => ${CODE_MINUTES})`
	};
	await db
		.insert(chatLinkCode)
		.values({ staffUserId: staffId, ...values })
		.onConflictDoUpdate({ target: chatLinkCode.staffUserId, set: values });
	return { code: `${code.slice(0, 5)}-${code.slice(5)}`, minutes: CODE_MINUTES };
}

async function mayDecide(tx: Db, staffId: string): Promise<(Decider & { name: string }) | null> {
	// Held until the decision commits: a role taken away meanwhile waits, or is seen here.
	const [person] = await tx.select().from(staffUser).where(eq(staffUser.id, staffId)).for('share');
	const refusal = signInRefusal(person, new Date(), getConfig().mcp.agentSignInMaxAgeDays);
	if (!person || refusal !== null) return null;
	if (!isStaffRole(person.role)) return null;
	return roleReaches(person.role, '/(admin)/admin/requests/[id=uuid]')
		? { id: person.id, email: person.email, name: person.name }
		: null;
}

const same = (who: ChatIdentity) =>
	and(
		eq(chatAccount.kind, who.kind),
		eq(chatAccount.tenantId, who.tenantId),
		eq(chatAccount.userId, who.userId)
	);

export type LinkOutcome = { ok: true; name: string } | { ok: false; reason: 'code' | 'throttled' };

export async function linkWithCode(db: Db, who: ChatIdentity, code: string): Promise<LinkOutcome> {
	const { allowed } = await consumeRateLimit(db, {
		key: rateLimitKey('chat-link', `${who.kind}:${who.tenantId}:${who.userId}`),
		...TRIES
	});
	if (!allowed) return { ok: false, reason: 'throttled' };

	return db.transaction(async (tx): Promise<LinkOutcome> => {
		const live = and(
			eq(chatLinkCode.codeHash, tokenDigest(normalized(code))),
			gt(chatLinkCode.expiresAt, sql`now()`)
		);
		// The person's row before the code's, as ending their access takes them.
		const [owner] = await tx
			.select({ staffId: chatLinkCode.staffUserId })
			.from(chatLinkCode)
			.where(live);
		const person = owner && (await mayDecide(tx, owner.staffId));
		if (!person) return { ok: false, reason: 'code' };
		const spent = await tx
			.delete(chatLinkCode)
			.where(live)
			.returning({ staffId: chatLinkCode.staffUserId });
		if (spent.length === 0) return { ok: false, reason: 'code' };

		// One account of each service for a person, and one person for an account.
		const actor = { type: 'staff', id: person.id } as const;
		await removeChatAccounts(
			tx,
			or(same(who), and(eq(chatAccount.kind, who.kind), eq(chatAccount.staffUserId, person.id)))!,
			{ actor }
		);
		const [account] = await tx
			.insert(chatAccount)
			.values({ ...who, staffUserId: person.id })
			.returning({ id: chatAccount.id });
		await recordEvent(tx, {
			action: 'chat_account.linked',
			actor,
			subjectType: 'chat_account',
			subjectId: account!.id,
			meta: { kind: who.kind }
		});
		return { ok: true, name: person.name };
	});
}

export async function unlinkAccount(
	db: Db,
	input: { id: string; staffId: string; origin: Origin }
): Promise<boolean> {
	return db.transaction(
		async (tx) =>
			(await removeChatAccounts(
				tx,
				and(eq(chatAccount.id, input.id), eq(chatAccount.staffUserId, input.staffId))!,
				{ actor: { type: 'staff', id: input.staffId }, origin: input.origin }
			)) > 0
	);
}

export async function listAccounts(db: Db, staffId: string) {
	return db
		.select({
			id: chatAccount.id,
			kind: chatAccount.kind,
			userId: chatAccount.userId,
			createdAt: chatAccount.createdAt
		})
		.from(chatAccount)
		.where(eq(chatAccount.staffUserId, staffId))
		.orderBy(chatAccount.kind);
}

/** Inside the caller's transaction, whose decision then rests on a role that cannot change. */
export async function deciderFor(
	tx: Db,
	who: ChatIdentity
): Promise<Decider | 'unlinked' | 'refused'> {
	const [account] = await tx
		.select({ staffId: chatAccount.staffUserId })
		.from(chatAccount)
		.where(same(who));
	if (!account) return 'unlinked';
	return (await mayDecide(tx, account.staffId)) ?? 'refused';
}
