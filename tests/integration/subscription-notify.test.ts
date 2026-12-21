import { desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	outboundEmail,
	subscription,
	updatePost,
	updatePostTranslation
} from '../../src/lib/server/db/schema';
import { JOBS } from '../../src/lib/server/jobs';
import {
	confirmSubscription,
	saveSubscription,
	subscribe,
	subscriptionByManageToken
} from '../../src/lib/server/subscriptions';
import { notifySubscribers } from '../../src/lib/server/subscriptions/notify';
import type { UpdateKind } from '../../src/lib/content-types';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;

const OPTIONS = {
	baseUrl: 'https://trust.example',
	enabledLocales: ['de', 'en'],
	defaultLocale: 'de'
};

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);
});

afterAll(async () => {
	await cleanUpMail();
	await close();
});

// The tick's select is deliberately unscoped — it has to see every due
// subscriber and every matching post (that is the feature). Which means a
// post left over from an earlier test in this file is just as "due" for a
// later test's freshly-backdated cursor as the post that test meant to
// exercise. Unlike subscriptions.test.ts, which deletes only the rows it
// created, isolation here has to be a clean slate: nothing short of it stops
// cross-test contamination in a query with no per-test scoping to filter by.
beforeEach(async () => {
	await db.delete(subscription);
	await db.delete(updatePost);
});

async function makePost(
	kind: UpdateKind,
	publishedAt: Date | null
): Promise<{ id: string; slug: string }> {
	const slug = `notify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const [row] = await db
		.insert(updatePost)
		.values({ slug, kind, publishedAt })
		.returning({ id: updatePost.id });
	await db.insert(updatePostTranslation).values([
		{ postId: row!.id, locale: 'de', title: `Titel ${slug}`, body: 'Rumpf' },
		{ postId: row!.id, locale: 'en', title: `Title ${slug}`, body: 'Body' }
	]);
	return { id: row!.id, slug };
}

async function makeSubscriber(topics: UpdateKind[], cursor: Date): Promise<string> {
	const email = `notify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
	const created = await subscribe(db, { email, locale: 'de', topics, origin: {} });
	const confirmed = await confirmSubscription(
		db,
		created.kind === 'already' ? '' : created.confirmToken,
		{}
	);
	await db
		.update(subscription)
		.set({ lastNotifiedAt: cursor })
		.where(eq(subscription.id, confirmed!.subscriptionId));
	return confirmed!.subscriptionId;
}

async function mailsFor(id: string): Promise<{ template: string; payload: unknown }[]> {
	const [row] = await db
		.select({ email: subscription.email })
		.from(subscription)
		.where(eq(subscription.id, id));
	if (!row) return [];
	return db
		.select({ template: outboundEmail.template, payload: outboundEmail.payload })
		.from(outboundEmail)
		.where(eq(outboundEmail.to, row.email))
		.orderBy(desc(outboundEmail.createdAt));
}

/** The links a queued notice carries, one per post it announces. */
function noticeUrls(payload: unknown): string[] {
	return (payload as { items: { url: string }[] }).items.map((item) => item.url);
}

async function cursorOf(id: string): Promise<Date> {
	const [row] = await db
		.select({ at: subscription.lastNotifiedAt })
		.from(subscription)
		.where(eq(subscription.id, id));
	return row!.at!;
}

describe('notifySubscribers', () => {
	it('queues one mail per due subscriber and advances the cursor to the post date', async () => {
		const publishedAt = new Date(Date.now() - 60_000);
		await makePost('advisory', publishedAt);
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);

		const mails = await mailsFor(id);
		expect(mails.filter((mail) => mail.template === 'subscription_notice')).toHaveLength(1);
		expect((await cursorOf(id)).getTime()).toBe(publishedAt.getTime());
	});

	// F-21: each notice carries a link minted for it, and only its digest is kept.
	it('mails a manage link that works and is not stored', async () => {
		await makePost('advisory', new Date(Date.now() - 60_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);

		const [mail] = await mailsFor(id);
		const token = new URL((mail!.payload as { url: string }).url).searchParams.get('token')!;
		expect((await subscriptionByManageToken(db, token))?.id).toBe(id);
		const stored = await db.execute(sql`
			SELECT row_to_json(s)::text FROM subscription s WHERE s.id = ${id}
			UNION ALL
			SELECT row_to_json(t)::text FROM subscription_manage_token t WHERE t.subscription_id = ${id}
		`);
		expect(stored).toHaveLength(2);
		expect(JSON.stringify(stored)).not.toContain(token);
	});

	it('sends nothing on a second tick with no new posts', async () => {
		await makePost('advisory', new Date(Date.now() - 60_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);
		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(1);
	});

	it('ignores a post outside the subscriber topics', async () => {
		await makePost('certification', new Date(Date.now() - 60_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

	// P4.8. Back-dating means "this was already announced"; the alternative is
	// mailing people about a change they were told about last week.
	it('never notifies about a back-dated post', async () => {
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));
		await makePost('advisory', new Date(Date.now() - 86_400_000));

		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

	// §6.3, the mirror case: the same predicate giving the same answer. Pinned
	// so both directions are known rather than discovered.
	it('notifies again when a live post is re-dated forward', async () => {
		const post = await makePost('advisory', new Date(Date.now() - 60_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);
		await db
			.update(updatePost)
			.set({ publishedAt: new Date(Date.now() - 1_000) })
			.where(eq(updatePost.id, post.id));
		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(2);
	});

	it('ignores a scheduled post until its date passes', async () => {
		await makePost('advisory', new Date(Date.now() + 3_600_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

	it('advances the cursor but queues nothing when every post is unsendable', async () => {
		const publishedAt = new Date(Date.now() - 60_000);
		const slug = `untranslated-${Date.now()}`;
		await db.insert(updatePost).values({ slug, kind: 'advisory', publishedAt });
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));

		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
		expect((await cursorOf(id)).getTime()).toBe(publishedAt.getTime());
	});

	// P4.18 end to end, and the regression test spec §14 asks for by name. The
	// unit test in Task 9 cannot reach this: it is the interaction between a
	// stale cursor, a save, and the next tick.
	it('sends nothing older than a save when a topic is added late', async () => {
		// A post the subscriber's topics did not match, so no tick ever moved
		// their cursor past it.
		await makePost('document', new Date(Date.now() - 86_400_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 172_800_000));

		await notifySubscribers(db, OPTIONS);
		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);

		// They now add `document`. Without the cursor advance in saveSubscription
		// this delivers a day of back catalogue in one mail.
		await saveSubscription(db, id, { locale: 'de', topics: ['advisory', 'document'] }, {});
		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

	// The tick's select runs outside the transaction that writes, so a save
	// committing in that window is rolled backwards by the `UPDATE` unless the
	// write is guarded — losing exactly the cursor push P4.18 exists to
	// perform, and delivering on the next tick the back catalogue the save was
	// meant to suppress. The proxy interposes the save in that window: after
	// the select has read the stale cursor, before the write.
	it('does not roll a concurrent save backwards', async () => {
		const advisoryAt = new Date(Date.now() - 60_000);
		await makePost('advisory', advisoryAt);
		// Newer than the advisory post, so a rolled-back cursor exposes it, and
		// older than the save, so a preserved cursor does not.
		await makePost('document', new Date(Date.now() - 30_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 172_800_000));

		let saved = false;
		const racy = new Proxy(db, {
			get(target, prop, receiver) {
				if (prop !== 'transaction') {
					const value = Reflect.get(target, prop, receiver);
					return typeof value === 'function' ? value.bind(target) : value;
				}
				return async (fn: Parameters<Db['transaction']>[0]) => {
					if (!saved) {
						saved = true;
						await saveSubscription(db, id, { locale: 'de', topics: ['advisory', 'document'] }, {});
					}
					return target.transaction(fn);
				};
			}
		}) as Db;

		// The advisory notice this tick queues is not the defect: the select
		// had already read the row, and at-least-once is the direction the
		// single transaction was chosen to fail in.
		await notifySubscribers(racy, OPTIONS);
		expect((await cursorOf(id)).getTime()).toBeGreaterThan(advisoryAt.getTime());

		await notifySubscribers(db, OPTIONS);
		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(1);
	});

	it('stops at its bound and leaves the rest for the next tick', async () => {
		await makePost('advisory', new Date(Date.now() - 60_000));
		const ids = [
			await makeSubscriber(['advisory'], new Date(Date.now() - 7_200_000)),
			await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000))
		];

		const first = await notifySubscribers(db, { ...OPTIONS, limit: 1 });
		expect(first.queued).toBe(1);
		// Ordered by last_notified_at ascending: the most overdue goes first.
		expect(
			(await mailsFor(ids[0]!)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(1);
		expect(
			(await mailsFor(ids[1]!)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);

		await notifySubscribers(db, { ...OPTIONS, limit: 1 });
		expect(
			(await mailsFor(ids[1]!)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(1);
	});

	// The two-subscriber, one-post case above cannot tell a `LIMIT` that
	// correctly bounds subscribers apart from one that wrongly bounds the
	// flat subscriber-post join: with one post, the row count and the
	// subscriber count are the same number, so a mis-scoped LIMIT produces
	// the same output. One subscriber with two due posts breaks the tie: the
	// CTE's LIMIT sees one subscriber either way, but only a LIMIT that
	// stayed inside the CTE lets both of that subscriber's posts survive the
	// join.
	it('the bound counts subscribers, not subscriber-post rows', async () => {
		const older = new Date(Date.now() - 7_200_000);
		const newer = new Date(Date.now() - 60_000);
		const olderPost = await makePost('advisory', older);
		const newerPost = await makePost('advisory', newer);
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 86_400_000));

		const result = await notifySubscribers(db, { ...OPTIONS, limit: 1 });
		expect(result.queued).toBe(1);

		const mails = (await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice');
		expect(mails).toHaveLength(1);

		// A LIMIT applied to the joined rows instead of the CTE would let only
		// one of these two posts through: the mail would carry one item
		// instead of two, and the cursor would land on the older post's date,
		// permanently skipping the newer one — the silent loss this task
		// exists to prevent.
		const urls = noticeUrls(mails[0]!.payload);
		expect(urls).toHaveLength(2);
		expect(urls.join(' ')).toContain(olderPost.slug);
		expect(urls.join(' ')).toContain(newerPost.slug);
		expect((await cursorOf(id)).getTime()).toBe(newer.getTime());
	});

	// Pins `notifySubscribers`' `byPost` keying (`${subscriptionId}:${postId}`,
	// not `postId` alone): two subscribers due for the same two posts in one
	// tick. Keying on the post id alone would find the first subscriber's
	// post object already cached when grouping the second subscriber's rows
	// and skip attaching it — the second subscriber's plan would carry too
	// few posts, or none at all, with no error anywhere.
	it('gives each of two subscribers due in the same tick its own posts', async () => {
		const older = new Date(Date.now() - 7_200_000);
		const newer = new Date(Date.now() - 60_000);
		const olderPost = await makePost('advisory', older);
		const newerPost = await makePost('advisory', newer);
		const ids = [
			await makeSubscriber(['advisory'], new Date(Date.now() - 172_800_000)),
			await makeSubscriber(['advisory'], new Date(Date.now() - 86_400_000))
		];

		const result = await notifySubscribers(db, { ...OPTIONS, limit: 2 });
		expect(result.queued).toBe(2);

		for (const id of ids) {
			const mails = (await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice');
			expect(mails).toHaveLength(1);
			const urls = noticeUrls(mails[0]!.payload);
			expect(urls).toHaveLength(2);
			expect(urls.join(' ')).toContain(olderPost.slug);
			expect(urls.join(' ')).toContain(newerPost.slug);
			expect((await cursorOf(id)).getTime()).toBe(newer.getTime());
		}
	});
});

describe('the notify job is registered', () => {
	it('runs every fifteen minutes', () => {
		const job = JOBS.find((entry) => entry.name === 'subscriptions:notify');
		// P4.14: a lone notice arrives promptly and a burst coalesces by itself,
		// so the interval IS the digest window and no cadence setting is needed.
		expect(job?.everyMs).toBe(15 * 60 * 1000);
	});
});
