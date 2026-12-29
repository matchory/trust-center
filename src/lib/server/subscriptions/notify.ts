import { asc, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newSecret, tokenDigest } from '../crypto/token';
import { livePost } from '../content/updates';
import { localizePath, pickTranslation } from '../../i18n/locale';
import { managePath, subscriptionLocale } from './index';
import { outboundEmail, subscription, subscriptionManageToken, updatePost } from '../db/schema';
import { defineSetting } from '../settings';
import type { Db } from '../db';
import type { MailNoticeItem, MailTemplate } from '../mail/templates';

export interface NoticePost {
	id: string;
	slug: string;
	kind: string;
	publishedAt: Date;
	translations: readonly { locale: string; title: string; body: string }[];
}

export interface NoticeSubscription {
	id: string;
	email: string;
	locale: string;
	manageToken: string;
	posts: readonly NoticePost[];
}

export interface NoticePlan {
	subscriptionId: string;
	/** By topic. */
	cursors: ReadonlyMap<string, Date>;
	/** Posts with no text this subscriber can read. */
	unreadable: readonly NoticePost[];
	mail: {
		to: string;
		locale: string;
		payload: { url: string; items: readonly MailNoticeItem[] };
	} | null;
}

// A plan even with no mail: the cursors must advance, or unsendable posts return on every tick.
export function planNotices(
	subscriptions: readonly NoticeSubscription[],
	options: {
		baseUrl: string;
		enabledLocales: readonly string[];
		defaultLocale: string;
	}
): NoticePlan[] {
	const plans: NoticePlan[] = [];

	for (const item of subscriptions) {
		if (item.posts.length === 0) continue;

		const locale = subscriptionLocale(item.locale, options.enabledLocales, options.defaultLocale);

		const items: MailNoticeItem[] = [];
		const unreadable: NoticePost[] = [];
		const cursors = new Map<string, Date>();

		for (const post of item.posts) {
			const cursor = cursors.get(post.kind);
			if (!cursor || post.publishedAt > cursor) cursors.set(post.kind, post.publishedAt);

			const title = pickTranslation(
				post.translations.map((row) => ({ locale: row.locale, value: row.title })),
				locale,
				options.defaultLocale
			);
			const body = pickTranslation(
				post.translations.map((row) => ({ locale: row.locale, value: row.body })),
				locale,
				options.defaultLocale
			);
			if (!title || !body) {
				unreadable.push(post);
				continue;
			}

			items.push({
				title: title.value,
				url: `${options.baseUrl}${localizePath('/updates', locale)}#update-${post.slug}`,
				isFallback: title.isFallback,
				fallbackLocale: title.isFallback ? title.locale : undefined
			});
		}

		plans.push({
			subscriptionId: item.id,
			cursors,
			unreadable,
			mail:
				items.length === 0
					? null
					: {
							to: item.email,
							locale,
							payload: {
								items,
								url: `${options.baseUrl}${managePath(item.manageToken, locale)}`
							}
						}
		});
	}

	return plans;
}

/**
 * Who has yet to hear of a post that had no text for them on its date: the topic's cursor is past it.
 * Void once the post's date changes, as the cursor then decides again.
 */
const awaitingText = defineSetting(
	'subscriptions.awaiting_text',
	z.array(
		z.object({
			postId: z.string(),
			publishedAt: z.string(),
			subscriptionIds: z.array(z.string())
		})
	),
	[]
);
type AwaitingText = Awaited<ReturnType<(typeof awaitingText)['get']>>;

async function stillAwaited(db: Db, stored: AwaitingText): Promise<AwaitingText> {
	if (stored.length === 0) return [];
	const [posts, subscriptions] = await Promise.all([
		db
			.select({ id: updatePost.id, publishedAt: updatePost.publishedAt })
			.from(updatePost)
			.where(
				inArray(
					updatePost.id,
					stored.map((entry) => entry.postId)
				)
			),
		db
			.select({ id: subscription.id })
			.from(subscription)
			.where(inArray(subscription.id, [...new Set(stored.flatMap((row) => row.subscriptionIds))]))
	]);
	const dates = new Map(posts.map((post) => [post.id, post.publishedAt?.toISOString()]));
	const live = new Set(subscriptions.map((row) => row.id));

	return stored
		.filter((entry) => dates.get(entry.postId) === entry.publishedAt)
		.map((entry) => ({
			...entry,
			subscriptionIds: entry.subscriptionIds.filter((id) => live.has(id))
		}))
		.filter((entry) => entry.subscriptionIds.length > 0);
}

/** What is still owed after `plans` are carried out. */
function owedAfter(
	owed: AwaitingText,
	plans: readonly NoticePlan[],
	mailed: ReadonlySet<string>
): AwaitingText {
	const byPost = new Map(
		owed.map((entry) => [
			entry.postId,
			{
				...entry,
				subscriptionIds: entry.subscriptionIds.filter((id) => !mailed.has(`${id}:${entry.postId}`))
			}
		])
	);
	for (const plan of plans) {
		for (const post of plan.unreadable) {
			const entry = byPost.get(post.id) ?? {
				postId: post.id,
				publishedAt: post.publishedAt.toISOString(),
				subscriptionIds: []
			};
			byPost.set(post.id, {
				...entry,
				subscriptionIds: [...new Set([...entry.subscriptionIds, plan.subscriptionId])]
			});
		}
	}
	return [...byPost.values()].filter((entry) => entry.subscriptionIds.length > 0);
}

/** Bounded, because `runJob` holds its advisory lock for the whole run. */
const DEFAULT_LIMIT = 500;

interface NoticeRow {
	subscription_id: string;
	email: string;
	locale: string;
	post_id: string;
	slug: string;
	kind: string;
	published_at: Date;
	translation_locale: string | null;
	title: string | null;
	body: string | null;
}

type MutablePost = Omit<NoticePost, 'translations'> & {
	translations: { locale: string; title: string; body: string }[];
};

/** Queueing and advancing commit together, so a crash re-sends rather than skips. */
export async function notifySubscribers(
	db: Db,
	options: {
		baseUrl: string;
		enabledLocales: readonly string[];
		defaultLocale: string;
		limit?: number;
	}
): Promise<{ queued: number; advanced: number }> {
	const limit = options.limit ?? DEFAULT_LIMIT;
	const live = livePost();

	const due = (await db.execute(sql`
		WITH due AS (
			SELECT s.id, s.email, s.locale
			FROM subscription s
			JOIN subscription_topic t ON t.subscription_id = s.id
			JOIN ${updatePost}
				ON ${updatePost.kind} = t.topic
			 AND ${updatePost.publishedAt} > t.last_notified_at
			 AND ${live}
			WHERE s.confirmed_at IS NOT NULL
			GROUP BY s.id
			ORDER BY min(t.last_notified_at)
			LIMIT ${limit}
		)
		SELECT
			due.id            AS subscription_id,
			due.email         AS email,
			due.locale        AS locale,
			${updatePost.id}  AS post_id,
			${updatePost.slug} AS slug,
			${updatePost.kind} AS kind,
			${updatePost.publishedAt} AS published_at,
			tr.locale         AS translation_locale,
			tr.title          AS title,
			tr.body           AS body
		FROM due
		JOIN subscription_topic t ON t.subscription_id = due.id
		JOIN ${updatePost}
			ON ${updatePost.kind} = t.topic
		 AND ${updatePost.publishedAt} > t.last_notified_at
		 AND ${live}
		LEFT JOIN update_post_translation tr ON tr.post_id = ${updatePost.id}
		ORDER BY due.id, ${updatePost.publishedAt} ASC
	`)) as unknown as NoticeRow[];

	const stored = await awaitingText.get(db);
	const owed = await stillAwaited(db, stored);
	const pairs = owed.flatMap((entry) =>
		entry.subscriptionIds.map((id) => ({ subscriptionId: id, postId: entry.postId }))
	);
	const nowReadable =
		pairs.length === 0
			? []
			: ((await db.execute(sql`
		WITH awaited AS (
			SELECT *
			FROM unnest(
				${sql.param(pairs.map((pair) => pair.subscriptionId))}::uuid[],
				${sql.param(pairs.map((pair) => pair.postId))}::uuid[]
			) AS a(subscription_id, post_id)
		), readable AS (
			SELECT s.id, s.email, s.locale, ${updatePost.id} AS post_id,
				${updatePost.slug}, ${updatePost.kind}, ${updatePost.publishedAt}
			FROM awaited a
			JOIN subscription s ON s.id = a.subscription_id
			JOIN ${updatePost} ON ${updatePost.id} = a.post_id
			JOIN subscription_topic t ON t.subscription_id = s.id AND t.topic = ${updatePost.kind}
			WHERE ${live} AND EXISTS (
				SELECT 1 FROM update_post_translation tr
				WHERE tr.post_id = ${updatePost.id}
				  AND (
					tr.locale = ${options.defaultLocale}
					OR (tr.locale = s.locale AND s.locale = ANY(${sql.param([...options.enabledLocales])}::text[]))
				  )
			)
			ORDER BY s.id, ${updatePost.id}
			LIMIT ${limit}
		)
		SELECT
			r.id              AS subscription_id,
			r.email           AS email,
			r.locale          AS locale,
			r.post_id         AS post_id,
			r.slug            AS slug,
			r.kind            AS kind,
			r.published_at    AS published_at,
			tr.locale         AS translation_locale,
			tr.title          AS title,
			tr.body           AS body
		FROM readable r
		JOIN update_post_translation tr ON tr.post_id = r.post_id
	`)) as unknown as NoticeRow[]);
	const rows = [...due, ...nowReadable];

	if (rows.length === 0) {
		if (owed.length < stored.length) await awaitingText.set(db, owed);
		return { queued: 0, advanced: 0 };
	}

	type Building = Omit<NoticeSubscription, 'posts'> & { posts: MutablePost[] };
	const bySubscription = new Map<string, Building>();
	const byPost = new Map<string, MutablePost>();

	for (const row of rows) {
		let item = bySubscription.get(row.subscription_id);
		if (!item) {
			item = {
				id: row.subscription_id,
				email: row.email,
				locale: row.locale,
				manageToken: newSecret(),
				posts: []
			};
			bySubscription.set(row.subscription_id, item);
		}

		const key = `${row.subscription_id}:${row.post_id}`;
		let post = byPost.get(key);
		if (!post) {
			post = {
				id: row.post_id,
				slug: row.slug,
				kind: row.kind,
				publishedAt: new Date(row.published_at),
				translations: []
			};
			byPost.set(key, post);
			item.posts.push(post);
		}

		// A post with no translation arrives with nulls and must still move its topic's cursor.
		if (row.translation_locale && row.title !== null && row.body !== null) {
			post.translations.push({
				locale: row.translation_locale,
				title: row.title,
				body: row.body
			});
		}
	}

	const plans = planNotices([...bySubscription.values()], options);
	if (plans.length === 0) return { queued: 0, advanced: 0 };

	const mails = plans.filter((plan) => plan.mail !== null);
	const mailed = new Set(nowReadable.map((row) => `${row.subscription_id}:${row.post_id}`));
	const awaited = owedAfter(owed, plans, mailed);

	await db.transaction(async (tx) => {
		// Before their topics, as a save locks them; the other order deadlocks.
		await tx
			.select({ id: subscription.id })
			.from(subscription)
			.where(
				inArray(
					subscription.id,
					plans.map((plan) => plan.subscriptionId)
				)
			)
			.orderBy(asc(subscription.id))
			.for('no key update');

		if (mails.length > 0) {
			// A concurrent unsubscribe fails this tick on the foreign key, so nobody gone is mailed.
			await tx.insert(subscriptionManageToken).values(
				mails.map((plan) => ({
					tokenHash: tokenDigest(bySubscription.get(plan.subscriptionId)!.manageToken),
					subscriptionId: plan.subscriptionId
				}))
			);
			await tx.insert(outboundEmail).values(
				mails.map((plan) => ({
					to: plan.mail!.to,
					template: 'subscription_notice' satisfies MailTemplate,
					locale: plan.mail!.locale,
					payload: plan.mail!.payload
				}))
			);
		}

		if (JSON.stringify(awaited) !== JSON.stringify(stored)) await awaitingText.set(tx, awaited);

		const values = sql.join(
			plans.flatMap((plan) =>
				[...plan.cursors].map(
					([topic, cursor]) =>
						sql`(${plan.subscriptionId}::uuid, ${topic}, ${cursor.toISOString()}::timestamptz)`
				)
			),
			sql`, `
		);
		// Only forward: a topic dropped and added again since the read starts at a later time.
		await tx.execute(sql`
			UPDATE subscription_topic t
			SET last_notified_at = v.cursor
			FROM (VALUES ${values}) AS v(id, topic, cursor)
			WHERE t.subscription_id = v.id
			  AND t.topic = v.topic
			  AND t.last_notified_at < v.cursor
		`);
	});

	return { queued: mails.length, advanced: plans.length };
}
