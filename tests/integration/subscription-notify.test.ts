import { and, desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	outboundEmail,
	setting,
	subscription,
	subscriptionTopic,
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

// The tick selects every due subscriber and post, an earlier test's included.
beforeEach(async () => {
	await db.delete(subscription);
	await db.delete(updatePost);
	await db.delete(setting).where(eq(setting.key, 'subscriptions.awaiting_text'));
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
		.update(subscriptionTopic)
		.set({ lastNotifiedAt: cursor })
		.where(eq(subscriptionTopic.subscriptionId, confirmed!.subscriptionId));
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

function noticeUrls(payload: unknown): string[] {
	return (payload as { items: { url: string }[] }).items.map((item) => item.url);
}

async function cursorOf(id: string, topic: UpdateKind = 'advisory'): Promise<Date> {
	const [row] = await db
		.select({ at: subscriptionTopic.lastNotifiedAt })
		.from(subscriptionTopic)
		.where(and(eq(subscriptionTopic.subscriptionId, id), eq(subscriptionTopic.topic, topic)));
	return row!.at;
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

	it('never notifies about a back-dated post', async () => {
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));
		await makePost('advisory', new Date(Date.now() - 86_400_000));

		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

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

	it('goes by the clock the portal shows updates by, and mails a post once whichever way it moves', async () => {
		const now = Date.now();
		const publishedAt = new Date(now + 3_600_000);
		await makePost('advisory', publishedAt);
		const id = await makeSubscriber(['advisory'], new Date(now - 3_600_000));
		const notices = async () =>
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice');

		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(now + 7_200_000);
			await notifySubscribers(db, OPTIONS);
			expect(await notices()).toHaveLength(1);
			expect(await cursorOf(id)).toEqual(publishedAt);

			vi.setSystemTime(now);
			await notifySubscribers(db, OPTIONS);
			vi.setSystemTime(now + 7_200_000);
			await notifySubscribers(db, OPTIONS);
			expect(await notices()).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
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

	it('sends nothing older than a save when a topic is added late', async () => {
		await makePost('document', new Date(Date.now() - 86_400_000));
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 172_800_000));

		await notifySubscribers(db, OPTIONS);
		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);

		await saveSubscription(db, id, { locale: 'de', topics: ['advisory', 'document'] }, {});
		await notifySubscribers(db, OPTIONS);

		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(0);
	});

	it('still mails what was live before a save, for the topics it keeps', async () => {
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));
		const post = await makePost('advisory', new Date(Date.now() - 60_000));

		await saveSubscription(db, id, { locale: 'en', topics: ['advisory'] }, {});
		await notifySubscribers(db, OPTIONS);

		const notices = (await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice');
		expect(notices.flatMap((mail) => noticeUrls(mail.payload))).toEqual([
			expect.stringContaining(post.slug)
		]);
	});

	it('mails the backlog of a kept topic and none of an added one', async () => {
		const id = await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000));
		const kept = await makePost('advisory', new Date(Date.now() - 60_000));
		await makePost('document', new Date(Date.now() - 30_000));

		await saveSubscription(db, id, { locale: 'de', topics: ['advisory', 'document'] }, {});
		await notifySubscribers(db, OPTIONS);

		const notices = (await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice');
		expect(notices.flatMap((mail) => noticeUrls(mail.payload))).toEqual([
			expect.stringContaining(kept.slug)
		]);
	});

	// The proxy lands a save between the tick's read of the cursor and its write.
	it('does not roll back a topic dropped and added again meanwhile', async () => {
		const advisoryAt = new Date(Date.now() - 60_000);
		await makePost('advisory', advisoryAt);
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
						await saveSubscription(db, id, { locale: 'de', topics: ['document'] }, {});
						await saveSubscription(db, id, { locale: 'de', topics: ['advisory'] }, {});
						await makePost('advisory', new Date(Date.now() - 30_000));
					}
					return target.transaction(fn);
				};
			}
		}) as Db;

		await notifySubscribers(racy, OPTIONS);
		expect((await cursorOf(id)).getTime()).toBeGreaterThan(advisoryAt.getTime());

		await notifySubscribers(db, OPTIONS);
		expect(
			(await mailsFor(id)).filter((mail) => mail.template === 'subscription_notice')
		).toHaveLength(1);
	});

	it('waits for a save that is under way before it takes any topic', async () => {
		const id = await makeSubscriber(['advisory', 'document'], new Date(Date.now() - 3_600_000));
		await makePost('advisory', new Date(Date.now() - 60_000));
		await makePost('document', new Date(Date.now() - 30_000));
		const topic = (name: UpdateKind) =>
			and(eq(subscriptionTopic.subscriptionId, id), eq(subscriptionTopic.topic, name));

		let tick: ReturnType<typeof notifySubscribers> | undefined;
		await db.transaction(async (tx) => {
			await tx.update(subscription).set({ locale: 'en' }).where(eq(subscription.id, id));
			await tx.select().from(subscriptionTopic).where(topic('document')).for('update');
			const [{ pid }] = (await tx.execute(sql`SELECT pg_backend_pid() AS pid`)) as unknown as [
				{ pid: number }
			];

			tick = notifySubscribers(db, OPTIONS);
			await expect
				.poll(
					async () =>
						(
							await db.execute(
								sql`SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`
							)
						).length
				)
				.toBe(1);
			const free = await tx
				.select()
				.from(subscriptionTopic)
				.where(topic('advisory'))
				.for('update', { skipLocked: true });
			expect(free).toHaveLength(1);
		});

		expect((await tick)?.queued).toBe(1);
	});

	it('moves only the cursor of the topic it mailed', async () => {
		const start = new Date(Date.now() - 3_600_000);
		const id = await makeSubscriber(['advisory', 'document'], start);
		const publishedAt = new Date(Date.now() - 60_000);
		await makePost('advisory', publishedAt);

		await notifySubscribers(db, OPTIONS);

		expect(await cursorOf(id)).toEqual(publishedAt);
		expect(await cursorOf(id, 'document')).toEqual(start);
	});

	it('stops at its bound and leaves the rest for the next tick', async () => {
		await makePost('advisory', new Date(Date.now() - 60_000));
		const ids = [
			await makeSubscriber(['advisory'], new Date(Date.now() - 7_200_000)),
			await makeSubscriber(['advisory'], new Date(Date.now() - 3_600_000))
		];

		const first = await notifySubscribers(db, { ...OPTIONS, limit: 1 });
		expect(first.queued).toBe(1);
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

	// Two due posts: with one post each, a LIMIT on the joined rows gives the same result.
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

		const urls = noticeUrls(mails[0]!.payload);
		expect(urls).toHaveLength(2);
		expect(urls.join(' ')).toContain(olderPost.slug);
		expect(urls.join(' ')).toContain(newerPost.slug);
		expect((await cursorOf(id)).getTime()).toBe(newer.getTime());
	});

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

describe('an update that comes due without text', () => {
	const HOUR = 3_600_000;
	const ago = (ms: number) => new Date(Date.now() - ms);

	async function untranslated(publishedAt: Date): Promise<string> {
		const [row] = await db
			.insert(updatePost)
			.values({
				slug: `late-${Math.random().toString(36).slice(2, 10)}`,
				kind: 'advisory',
				publishedAt
			})
			.returning({ id: updatePost.id });
		return row!.id;
	}

	const write = (postId: string, locale: string, title: string) =>
		db.insert(updatePostTranslation).values({ postId, locale, title, body: 'Rumpf' });

	const titles = async (id: string) =>
		(await mailsFor(id))
			.filter((mail) => mail.template === 'subscription_notice')
			.flatMap((mail) => (mail.payload as { items: { title: string }[] }).items)
			.map((item) => item.title)
			.sort();

	it('is mailed once when it has text, and holds back nothing dated after it', async () => {
		const late = await untranslated(ago(2 * HOUR));
		const other = await makePost('advisory', ago(HOUR));
		const id = await makeSubscriber(['advisory'], ago(3 * HOUR));

		await notifySubscribers(db, OPTIONS);
		expect(await titles(id)).toEqual([`Titel ${other.slug}`]);
		const cursor = await cursorOf(id);

		await write(late, 'de', 'Nachgereicht');
		await notifySubscribers(db, OPTIONS);
		await notifySubscribers(db, OPTIONS);

		expect(await titles(id)).toEqual(['Nachgereicht', `Titel ${other.slug}`]);
		expect(await cursorOf(id)).toEqual(cursor);
	});

	it('reaches those who could not read it, and nobody who could', async () => {
		const post = await untranslated(ago(HOUR));
		await write(post, 'en', 'English first');
		const german = await makeSubscriber(['advisory'], ago(2 * HOUR));
		const english = await makeSubscriber(['advisory'], ago(2 * HOUR));
		await db.update(subscription).set({ locale: 'en' }).where(eq(subscription.id, english));

		await notifySubscribers(db, OPTIONS);
		expect(await titles(german)).toEqual([]);

		await write(post, 'de', 'Dann Deutsch');
		await notifySubscribers(db, OPTIONS);

		expect(await titles(german)).toEqual(['Dann Deutsch']);
		expect(await titles(english)).toEqual(['English first']);
	});

	it('reaches everyone once across ticks that stop at their bound', async () => {
		const post = await untranslated(ago(HOUR));
		const ids = [
			await makeSubscriber(['advisory'], ago(4 * HOUR)),
			await makeSubscriber(['advisory'], ago(3 * HOUR)),
			await makeSubscriber(['advisory'], ago(2 * HOUR))
		];
		await notifySubscribers(db, { ...OPTIONS, limit: 2 });
		await write(post, 'de', 'Nachgereicht');

		for (let tick = 0; tick < 4; tick++) await notifySubscribers(db, { ...OPTIONS, limit: 1 });

		for (const id of ids) expect(await titles(id)).toEqual(['Nachgereicht']);
	});

	it('is not mailed for a date it no longer has', async () => {
		const post = await untranslated(ago(HOUR));
		const id = await makeSubscriber(['advisory'], ago(2 * HOUR));
		await notifySubscribers(db, OPTIONS);

		await db
			.update(updatePost)
			.set({ publishedAt: ago(48 * HOUR) })
			.where(eq(updatePost.id, post));
		await write(post, 'de', 'Zurückdatiert');
		await notifySubscribers(db, OPTIONS);

		expect(await titles(id)).toEqual([]);
	});

	it('is not mailed to somebody who has since left', async () => {
		const post = await untranslated(ago(HOUR));
		const gone = await makeSubscriber(['advisory'], ago(2 * HOUR));
		const dropped = await makeSubscriber(['advisory'], ago(2 * HOUR));
		await notifySubscribers(db, OPTIONS);

		await db.delete(subscription).where(eq(subscription.id, gone));
		await saveSubscription(db, dropped, { locale: 'de', topics: ['document'] }, {});
		await write(post, 'de', 'Nachgereicht');

		expect((await notifySubscribers(db, OPTIONS)).queued).toBe(0);
		expect(await titles(dropped)).toEqual([]);
	});
});

describe('the notify job is registered', () => {
	it('runs every fifteen minutes', () => {
		const job = JOBS.find((entry) => entry.name === 'subscriptions:notify');
		expect(job?.everyMs).toBe(15 * 60 * 1000);
	});
});
