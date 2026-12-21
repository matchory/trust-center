import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';
import type { UpdateKind } from '../../content-types';
import { localizePath } from '../../i18n/locale';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { subscription, subscriptionManageToken, subscriptionTopic } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import type { Db } from '../db';

/** Drizzle's transaction handle is not exported anywhere, and `Db` is not
 * assignable to it. Derived from `Db` rather than re-declared so it cannot
 * drift from whatever `db.transaction` actually hands a callback. */
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/** As `magic_link` does: a database disclosure hands the reader no working link. */
export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
	return randomBytes(32).toString('base64url');
}

/**
 * The locale every subscriber-facing mail and link must use: the stored one,
 * unless the operator has since removed it from LOCALES. Such a mail would
 * still render — `assertIsLocale` validates against the compiled catalogs, not
 * the enabled ones — but the manage link it carries would 404, because
 * `classifyPath` rejects a disabled prefix. A dead unsubscribe link is the
 * defect §4.2 is about (P4.20).
 */
export function subscriptionLocale(
	stored: string,
	locales: readonly string[],
	defaultLocale: string
): string {
	return locales.includes(stored) ? stored : defaultLocale;
}

/** The one shape of the manage link. Two mails carry it and one redirect lands
 * on it, so the token encoding and the locale prefix are built here rather than
 * three times over. */
export function managePath(token: string, locale: string): string {
	return localizePath(`/subscribe/manage?token=${encodeURIComponent(token)}`, locale);
}

/** The form submits the complete set, so an empty selection would clear it —
 * which §5 refuses at the form rather than here, because a subscription that
 * matches nothing is a row that exists to send no mail. */
async function replaceTopics(
	tx: DbTransaction,
	subscriptionId: string,
	topics: readonly UpdateKind[]
): Promise<void> {
	// Deduped here rather than in each caller's form schema, as `createRequest`
	// dedupes its document ids: subscription_topic has a composite primary key,
	// so a repeated value raises 23505 and 500s — and because the `already` path
	// returns before topics are written, that 500 would answer "is this address
	// subscribed?" for anyone who asked (P4.4). A caller cannot see that from
	// the signature, so it cannot be the caller's job.
	const unique = [...new Set(topics)];
	await tx.delete(subscriptionTopic).where(eq(subscriptionTopic.subscriptionId, subscriptionId));
	if (unique.length > 0) {
		await tx.insert(subscriptionTopic).values(unique.map((topic) => ({ subscriptionId, topic })));
	}
}

export type SubscribeResult =
	| { kind: 'created' | 'resent'; subscriptionId: string; confirmToken: string }
	| { kind: 'already'; subscriptionId: string };

/**
 * The three outcomes of spec §4.3, each with exactly the one mail it sends,
 * queued in the transaction that decided it. The caller returns the same
 * response in every case, which is what makes the endpoint
 * enumeration-resistant: a stranger who guesses an address learns nothing.
 *
 * A confirmed row is never touched (P4.4). Replacing the topics on an
 * *unconfirmed* row is not the same act — nobody has proven control of that
 * mailbox, no mail is being delivered on its strength, and the row is
 * indistinguishable from one this submission created.
 *
 * The confirmation token is returned for the suites that follow it; the route
 * has no use for it, since the mail carries it.
 */
export async function subscribe(
	db: Db,
	input: {
		email: string;
		locale: string;
		topics: readonly UpdateKind[];
		origin: Origin;
	}
): Promise<SubscribeResult> {
	// Lowercased here rather than at the call site, as `upsertRequester` does,
	// so the unique constraint is the real one rather than a near-miss.
	const email = input.email.trim().toLowerCase();
	const token = newToken();
	const config = getConfig();
	const expiresAt = new Date(Date.now() + config.magicLinkTtlMinutes * 60_000);

	return db.transaction(async (tx) => {
		const requested = async (subscriptionId: string): Promise<SubscribeResult> => {
			await enqueueEmail(tx, {
				to: email,
				template: 'subscription_confirm',
				locale: input.locale,
				payload: {
					url: `${config.baseUrl}${localizePath(
						`/subscribe/confirm?token=${encodeURIComponent(token)}`,
						input.locale
					)}`
				}
			});
			await recordEvent(tx, {
				// `system`, not `subscriber`: nobody has proven they control that
				// address yet, exactly as `access_request.submitted` reasons. The
				// `subscriber` actor starts at confirmation, which is the moment
				// consent becomes a fact worth attributing (spec §10.1).
				actor: { type: 'system', id: null },
				action: 'subscription.requested',
				subjectType: 'subscription',
				subjectId: subscriptionId,
				...input.origin,
				// No address and no topic list: spec §10.2 confines subscriber personal
				// data to ip, ua and actor_id. The row itself holds the rest.
				meta: { topicCount: input.topics.length }
			});
			return { kind: inserted ? 'created' : 'resent', subscriptionId, confirmToken: token };
		};

		// Insert-or-nothing rather than select-then-insert: this endpoint is
		// unauthenticated, and two concurrent submissions for one address would
		// otherwise race into a unique violation that surfaces as a 500.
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
			return requested(inserted.id);
		}

		const [existing] = await tx
			.select({ id: subscription.id, confirmedAt: subscription.confirmedAt })
			.from(subscription)
			.where(eq(subscription.email, email))
			.for('update');

		// The insert conflicted, so the row exists; a missing one here means the
		// row was deleted between the two statements, which only unsubscribing
		// does. Throwing is right: retrying would be a second surprise.
		if (!existing) throw new Error('subscription disappeared between insert and select');

		if (existing.confirmedAt) {
			// Changes nothing and audits nothing (P4.4, P4.17): an unauthenticated
			// caller must not edit — or append audit rows against — a stranger's
			// subscription. The mail is the only trace, and outbound_email holds
			// it. It carries the manage link, which is the recovery path for
			// someone who has lost every mail we sent them, and a stranger's
			// credential never reaches a response body — only their mailbox.
			//
			// The subscription's own locale, not the submitter's (spec §6.4),
			// clamped as every other subscriber-facing mail is: a locale the
			// operator has since disabled would make this recovery link 404.
			const found = await issueManageToken(tx, existing.id);
			if (found) {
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
				confirmTokenHash: hashToken(token),
				confirmExpiresAt: expiresAt
			})
			.where(eq(subscription.id, existing.id));
		await replaceTopics(tx, existing.id, input.topics);

		return requested(existing.id);
	});
}

/**
 * A new manage link for a confirmed subscription, for the `already` branch of
 * §4.3, which mails it to the address rather than returning it. Never surface
 * this to a response body. Null for a row that is not (or no longer) confirmed.
 *
 * Returns the subscription's own locale alongside the token: spec §6.4 makes
 * the stored locale the rule for every subscriber-facing mail, not the
 * submitter's — a re-submission from a browser in a different language must
 * not mail the wrong language or link to it.
 */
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

/**
 * One conditional update, as `consumeMagicLink` does: two concurrent presses of
 * the same button cannot both return a row, because the second matches nothing.
 * That is what makes the confirmation token single-use without a second read.
 *
 * Returns null for an unknown, spent, or expired token — the page cannot tell
 * them apart and should not try.
 */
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
				// `now()`, never null: this is what stops a new subscriber receiving
				// the entire back catalogue in their first mail (P4.6).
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

		await recordEvent(tx, {
			// The fourth actor (P4.11). `system` would make "who consented"
			// unanswerable in precisely the case where consent is the fact being
			// evidenced. The id is the subscription UUID; the address is nowhere.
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
	/** Carried so the manage page can rebuild its own URL after a locale
	 * change — the caller already holds it, so this exposes nothing new. */
	manageToken: string;
	topics: UpdateKind[];
}

/**
 * Any manage token ever mailed, matched by its digest. None is retired (P4.16):
 * an unsubscribe link in a mail from eighteen months ago must still work.
 */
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

/**
 * Advancing the cursor is not incidental to this write (P4.18). The cursor only
 * moves when a tick finds posts, so a subscriber whose topics matched nothing
 * for months still carries their confirmation-time cursor; adding a topic would
 * then deliver everything of that kind published since. Unconditional rather
 * than conditional on the set widening, because narrowing and widening again in
 * one sitting would slip past a comparison.
 */
export async function saveSubscription(
	db: Db,
	id: string,
	input: { locale: string; topics: readonly UpdateKind[] },
	origin: Origin
): Promise<void> {
	await db.transaction(async (tx) => {
		// A subscription unsubscribed since the page loaded is saved by nobody.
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

/**
 * Deletion rather than a suppression record (P4.13). The subscription has no
 * dependents needing referential integrity (its manage tokens cascade), so
 * deleting reaches the same place pseudonymisation reaches for a requester: the
 * audit events survive, and the UUID in `actor_id` now points at nothing.
 *
 * The event's `actor_id` is deliberately not cleared (spec §10.2): the triggers
 * would permit it, but it would destroy an auditor's ability to read "confirmed
 * on the 3rd, left on the 20th" as one story, for no privacy gain once the UUID
 * points at nothing.
 */
export async function unsubscribe(db: Db, id: string, origin: Origin): Promise<void> {
	await db.transaction(async (tx) => {
		// Two presses of the button both found the subscription; only the one
		// whose delete removed it records leaving.
		const deleted = await tx
			.delete(subscription)
			.where(eq(subscription.id, id))
			.returning({ id: subscription.id });
		if (deleted.length === 0) return;
		await recordEvent(tx, {
			actor: { type: 'subscriber', id },
			action: 'subscription.unsubscribed',
			subjectType: 'subscription',
			subjectId: id,
			...origin
		});
	});
}

/**
 * A row whose confirmation token has expired can never become confirmed, so it
 * is garbage holding an address nobody proved they control. Folded into
 * `retention:sweep` rather than becoming a sixth timer (spec §8).
 */
export async function sweepUnconfirmedSubscriptions(db: Db): Promise<{ deleted: number }> {
	const deleted = await db
		.delete(subscription)
		.where(and(isNull(subscription.confirmedAt), lt(subscription.confirmExpiresAt, new Date())))
		.returning({ id: subscription.id });

	return { deleted: deleted.length };
}
