import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';
import type { UpdateKind } from '../../content-types';
import { localizePath } from '../../i18n/locale';
import { subscription, subscriptionManageToken, subscriptionTopic } from '../db/schema';
import type { Db } from '../db';

/** Drizzle does not export its transaction type, and `Db` is not assignable to it. */
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
	return randomBytes(32).toString('base64url');
}

/** A mail in a locale since removed would still render, but its unsubscribe link would 404. */
export function subscriptionLocale(
	stored: string,
	locales: readonly string[],
	defaultLocale: string
): string {
	return locales.includes(stored) ? stored : defaultLocale;
}

export function managePath(token: string, locale: string): string {
	return localizePath(`/subscribe/manage?token=${encodeURIComponent(token)}`, locale);
}

async function replaceTopics(
	tx: DbTransaction,
	subscriptionId: string,
	topics: readonly UpdateKind[]
): Promise<void> {
	// A repeated topic violates the primary key, and as a confirmed address never gets this far, the
	// 500 would reveal who is subscribed.
	const unique = [...new Set(topics)];
	await tx.delete(subscriptionTopic).where(eq(subscriptionTopic.subscriptionId, subscriptionId));
	if (unique.length > 0) {
		await tx.insert(subscriptionTopic).values(unique.map((topic) => ({ subscriptionId, topic })));
	}
}

export type SubscribeResult =
	| { kind: 'created' | 'resent'; subscriptionId: string; confirmToken: string }
	| { kind: 'already'; subscriptionId: string };

/** The caller answers every outcome alike, so a guessed address learns nothing. */
export async function subscribe(
	db: Db,
	input: {
		email: string;
		locale: string;
		topics: readonly UpdateKind[];
		ttlMinutes: number;
	}
): Promise<SubscribeResult> {
	const email = input.email.trim().toLowerCase();
	const token = newToken();
	const expiresAt = new Date(Date.now() + input.ttlMinutes * 60_000);

	return db.transaction(async (tx) => {
		// Not select-then-insert: concurrent submissions would race into a 500.
		const [inserted] = await tx
			.insert(subscription)
			.values({
				email,
				locale: input.locale,
				confirmTokenHash: hashToken(token),
				confirmExpiresAt: expiresAt
			})
			.onConflictDoNothing({ target: subscription.email })
			.returning({ id: subscription.id });

		if (inserted) {
			await replaceTopics(tx, inserted.id, input.topics);
			return { kind: 'created', subscriptionId: inserted.id, confirmToken: token };
		}

		const [existing] = await tx
			.select({ id: subscription.id, confirmedAt: subscription.confirmedAt })
			.from(subscription)
			.where(eq(subscription.email, email))
			.for('update');

		if (!existing) throw new Error('subscription disappeared between insert and select');

		if (existing.confirmedAt) return { kind: 'already', subscriptionId: existing.id };

		await tx
			.update(subscription)
			.set({
				locale: input.locale,
				confirmTokenHash: hashToken(token),
				confirmExpiresAt: expiresAt
			})
			.where(eq(subscription.id, existing.id));
		await replaceTopics(tx, existing.id, input.topics);

		return { kind: 'resent', subscriptionId: existing.id, confirmToken: token };
	});
}

/** For mailing to the address only: never put it in a response body. */
export async function issueManageToken(
	db: Db,
	id: string
): Promise<{ token: string; locale: string } | null> {
	return db.transaction(async (tx) => {
		// Locked so a concurrent unsubscribe cannot fail the insert's foreign key.
		const [row] = await tx
			.select({ locale: subscription.locale })
			.from(subscription)
			.where(and(eq(subscription.id, id), isNotNull(subscription.confirmedAt)))
			.for('update');
		if (!row) return null;

		const token = newToken();
		await tx
			.insert(subscriptionManageToken)
			.values({ tokenHash: hashToken(token), subscriptionId: id });
		return { token, locale: row.locale };
	});
}

export interface ConfirmedSubscription {
	subscriptionId: string;
	email: string;
	locale: string;
}

export async function confirmSubscription(
	db: Db,
	token: string
): Promise<ConfirmedSubscription | null> {
	const now = new Date();

	const [row] = await db
		.update(subscription)
		.set({
			confirmedAt: now,
			confirmTokenHash: null,
			confirmExpiresAt: null,
			// Never null, or the first mail would carry the entire back catalogue.
			lastNotifiedAt: now
		})
		.where(
			and(
				eq(subscription.confirmTokenHash, hashToken(token)),
				isNull(subscription.confirmedAt),
				gt(subscription.confirmExpiresAt, now)
			)
		)
		.returning({
			id: subscription.id,
			email: subscription.email,
			locale: subscription.locale
		});

	if (!row) return null;
	return { subscriptionId: row.id, email: row.email, locale: row.locale };
}

export interface ManagedSubscription {
	id: string;
	email: string;
	locale: string;
	manageToken: string;
	topics: UpdateKind[];
}

/** No manage token is ever retired: an unsubscribe link in an old mail must still work. */
export async function subscriptionByManageToken(
	db: Db,
	token: string
): Promise<ManagedSubscription | null> {
	const [row] = await db
		.select({
			id: subscription.id,
			email: subscription.email,
			locale: subscription.locale
		})
		.from(subscriptionManageToken)
		.innerJoin(subscription, eq(subscription.id, subscriptionManageToken.subscriptionId))
		.where(eq(subscriptionManageToken.tokenHash, hashToken(token)));

	if (!row) return null;

	const topics = await db
		.select({ topic: subscriptionTopic.topic })
		.from(subscriptionTopic)
		.where(eq(subscriptionTopic.subscriptionId, row.id))
		.orderBy(asc(subscriptionTopic.topic));

	return {
		...row,
		manageToken: token,
		topics: topics.map((item) => item.topic as UpdateKind)
	};
}

// Always advances the cursor, or an added topic would deliver everything published since the last
// mail.
export async function saveSubscription(
	db: Db,
	id: string,
	input: { locale: string; topics: readonly UpdateKind[] }
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.update(subscription)
			.set({ locale: input.locale, lastNotifiedAt: new Date() })
			.where(eq(subscription.id, id));
		await replaceTopics(tx, id, input.topics);
	});
}

export async function unsubscribe(db: Db, id: string): Promise<void> {
	await db.delete(subscription).where(eq(subscription.id, id));
}

export async function sweepUnconfirmedSubscriptions(db: Db): Promise<{ deleted: number }> {
	const deleted = await db
		.delete(subscription)
		.where(and(isNull(subscription.confirmedAt), lt(subscription.confirmExpiresAt, new Date())))
		.returning({ id: subscription.id });

	return { deleted: deleted.length };
}
