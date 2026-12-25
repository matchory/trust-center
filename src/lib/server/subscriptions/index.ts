import { and, asc, eq, gt, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { newSecret, tokenDigest } from '../crypto/token';
import type { UpdateKind } from '../../content-types';
import { localizePath } from '../../i18n/locale';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { auditEvent, subscription, subscriptionManageToken, subscriptionTopic } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import type { Db } from '../db';

/** Drizzle does not export its transaction type, and `Db` is not assignable to it. */
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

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
		origin: Origin;
	}
): Promise<SubscribeResult> {
	const email = input.email.trim().toLowerCase();
	const token = newSecret();
	const config = getConfig();
	const expiresAt = new Date(Date.now() + config.magicLinkTtlMinutes * 60_000);

	return db.transaction(async (tx) => {
		const requested = async (
			kind: 'created' | 'resent',
			subscriptionId: string
		): Promise<SubscribeResult> => {
			await enqueueEmail(tx, {
				to: email,
				template: 'subscription_confirm',
				locale: input.locale,
				payload: {
					url: `${config.baseUrl}${localizePath(
						`/subscribe/confirm?token=${encodeURIComponent(token)}`,
						input.locale
					)}`,
					linkTtlMinutes: config.magicLinkTtlMinutes
				}
			});
			await recordEvent(tx, {
				actor: { type: 'system', id: null },
				action: 'subscription.requested',
				subjectType: 'subscription',
				subjectId: subscriptionId,
				...input.origin,
				meta: { topicCount: input.topics.length }
			});
			return { kind, subscriptionId, confirmToken: token };
		};

		// Not select-then-insert: concurrent submissions would race into a 500.
		const [inserted] = await tx
			.insert(subscription)
			.values({
				email,
				locale: input.locale,
				confirmTokenHash: tokenDigest(token),
				confirmExpiresAt: expiresAt
			})
			.onConflictDoNothing({ target: subscription.email })
			.returning({ id: subscription.id });

		if (inserted) {
			await replaceTopics(tx, inserted.id, input.topics);
			return requested('created', inserted.id);
		}

		const [existing] = await tx
			.select({ id: subscription.id, confirmedAt: subscription.confirmedAt })
			.from(subscription)
			.where(eq(subscription.email, email))
			.for('update');

		if (!existing) throw new Error('subscription disappeared between insert and select');

		if (existing.confirmedAt) {
			// Changes and records nothing: the caller has not proven the address is theirs. The manage
			// link goes to its mailbox only, never into the response.
			const found = await issueManageToken(tx, existing.id);
			if (found) {
				// Clamped: a link in a locale disabled since would 404.
				const locale = subscriptionLocale(found.locale, config.locales, config.defaultLocale);
				await enqueueEmail(tx, {
					to: email,
					template: 'subscription_already',
					locale,
					payload: { url: `${config.baseUrl}${managePath(found.token, locale)}` }
				});
			}
			return { kind: 'already', subscriptionId: existing.id };
		}

		await tx
			.update(subscription)
			.set({
				locale: input.locale,
				confirmTokenHash: tokenDigest(token),
				confirmExpiresAt: expiresAt
			})
			.where(eq(subscription.id, existing.id));
		await replaceTopics(tx, existing.id, input.topics);

		return requested('resent', existing.id);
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

		const token = newSecret();
		await tx
			.insert(subscriptionManageToken)
			.values({ tokenHash: tokenDigest(token), subscriptionId: id });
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
	token: string,
	origin: Origin
): Promise<ConfirmedSubscription | null> {
	const now = new Date();

	return db.transaction(async (tx) => {
		const [row] = await tx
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
					eq(subscription.confirmTokenHash, tokenDigest(token)),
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

		await recordEvent(tx, {
			actor: { type: 'subscriber', id: row.id },
			action: 'subscription.confirmed',
			subjectType: 'subscription',
			subjectId: row.id,
			...origin
		});

		return { subscriptionId: row.id, email: row.email, locale: row.locale };
	});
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
		.where(eq(subscriptionManageToken.tokenHash, tokenDigest(token)));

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
	input: { locale: string; topics: readonly UpdateKind[] },
	origin: Origin
): Promise<void> {
	await db.transaction(async (tx) => {
		const saved = await tx
			.update(subscription)
			.set({ locale: input.locale, lastNotifiedAt: new Date() })
			.where(eq(subscription.id, id))
			.returning({ id: subscription.id });
		if (saved.length === 0) return;
		await replaceTopics(tx, id, input.topics);

		await recordEvent(tx, {
			actor: { type: 'subscriber', id },
			action: 'subscription.topics_changed',
			subjectType: 'subscription',
			subjectId: id,
			...origin,
			meta: { topicCount: input.topics.length, locale: input.locale }
		});
	});
}

/** The erasure path of the log. Every event here is the subscriber's own, none a staff member's. */
async function clearSubscriptionEvents(tx: DbTransaction, ids: readonly string[]): Promise<number> {
	if (ids.length === 0) return 0;
	const cleared = await tx
		.update(auditEvent)
		.set({ ip: null, ua: null })
		.where(and(eq(auditEvent.subjectType, 'subscription'), inArray(auditEvent.subjectId, [...ids])))
		.returning({ id: auditEvent.id });
	return cleared.length;
}

export async function unsubscribe(db: Db, id: string): Promise<void> {
	await db.transaction(async (tx) => {
		const deleted = await tx
			.delete(subscription)
			.where(eq(subscription.id, id))
			.returning({ id: subscription.id });
		if (deleted.length === 0) return;
		await clearSubscriptionEvents(tx, [id]);
		await recordEvent(tx, {
			// `actor_id` naming a row that is gone is intended.
			actor: { type: 'subscriber', id },
			action: 'subscription.unsubscribed',
			subjectType: 'subscription',
			subjectId: id
		});
	});
}

/** Not recorded: an event beside the purge's own would lead back to the person. */
export async function eraseSubscription(tx: DbTransaction, email: string): Promise<number> {
	const deleted = await tx
		.delete(subscription)
		.where(eq(subscription.email, email))
		.returning({ id: subscription.id });
	return clearSubscriptionEvents(
		tx,
		deleted.map((row) => row.id)
	);
}

export async function sweepUnconfirmedSubscriptions(db: Db): Promise<{ deleted: number }> {
	return db.transaction(async (tx) => {
		const deleted = await tx
			.delete(subscription)
			.where(and(isNull(subscription.confirmedAt), lt(subscription.confirmExpiresAt, new Date())))
			.returning({ id: subscription.id });
		await clearSubscriptionEvents(
			tx,
			deleted.map((row) => row.id)
		);
		return { deleted: deleted.length };
	});
}
