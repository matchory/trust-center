import { describe, expect, it } from 'vitest';
import { planNotices } from '../../src/lib/server/subscriptions/notify';
import type { NoticePost, NoticeSubscription } from '../../src/lib/server/subscriptions/notify';

const OPTIONS = {
	baseUrl: 'https://trust.example',
	enabledLocales: ['de', 'en'],
	defaultLocale: 'de'
};

function post(seed: Partial<NoticePost> & { id: string; publishedAt: Date }): NoticePost {
	return {
		...seed,
		slug: seed.slug ?? seed.id,
		kind: seed.kind ?? 'advisory',
		translations: seed.translations ?? [
			{ locale: 'de', title: `Titel ${seed.id}`, body: 'Rumpf' },
			{ locale: 'en', title: `Title ${seed.id}`, body: 'Body' }
		]
	};
}

function subscriber(posts: NoticePost[], locale = 'de'): NoticeSubscription {
	return { id: 'sub-1', email: 'a@example.test', locale, manageToken: 'tok', posts };
}

describe('planNotices', () => {
	it('builds one mail with an item per post', () => {
		const plan = planNotices(
			[
				subscriber([
					post({ id: 'a', slug: 'alpha', publishedAt: new Date('2026-03-01T10:00:00Z') }),
					post({ id: 'b', slug: 'beta', publishedAt: new Date('2026-03-02T10:00:00Z') })
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.mail?.payload.items).toHaveLength(2);
		expect(plan.mail?.payload.items[0]).toEqual({
			title: 'Titel a',
			url: 'https://trust.example/de/updates#update-alpha',
			isFallback: false
		});
		expect(plan.mail?.payload.url).toBe('https://trust.example/de/subscribe/manage?token=tok');
	});

	// Never now(): a post going live between the select and the update would never be sent.
	it('advances the cursor to the maximum publishedAt actually included', () => {
		const plan = planNotices(
			[
				subscriber([
					post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z') }),
					post({ id: 'b', publishedAt: new Date('2026-03-02T10:00:00Z') })
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.cursors).toEqual(new Map([['advisory', new Date('2026-03-02T10:00:00.000Z')]]));
	});

	it('gives two subscribers with different posts different cursors', () => {
		const early = post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z') });
		const late = post({ id: 'b', publishedAt: new Date('2026-03-05T10:00:00Z') });

		const plans = planNotices(
			[
				{ ...subscriber([early]), id: 'sub-1' },
				{ ...subscriber([early, late]), id: 'sub-2' }
			],
			OPTIONS
		);

		expect(plans[0]!.cursors).toEqual(
			new Map([['advisory', new Date('2026-03-01T10:00:00.000Z')]])
		);
		expect(plans[1]!.cursors).toEqual(
			new Map([['advisory', new Date('2026-03-05T10:00:00.000Z')]])
		);
	});

	it('advances each topic to its own latest post', () => {
		const plan = planNotices(
			[
				subscriber([
					post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z') }),
					post({ id: 'b', kind: 'document', publishedAt: new Date('2026-03-02T10:00:00Z') })
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.cursors).toEqual(
			new Map([
				['advisory', new Date('2026-03-01T10:00:00Z')],
				['document', new Date('2026-03-02T10:00:00Z')]
			])
		);
	});

	it('skips a post with no title in the requested or default locale, and still advances', () => {
		const plan = planNotices(
			[
				subscriber([
					post({
						id: 'a',
						publishedAt: new Date('2026-03-01T10:00:00Z'),
						translations: [{ locale: 'fr', title: 'Titre', body: 'Corps' }]
					})
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.mail).toBeNull();
		expect(plan.cursors).toEqual(new Map([['advisory', new Date('2026-03-01T10:00:00.000Z')]]));
	});

	it('advances past a skipped post that is later than the last usable one', () => {
		const plan = planNotices(
			[
				subscriber([
					post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z') }),
					post({
						id: 'b',
						publishedAt: new Date('2026-03-05T10:00:00Z'),
						translations: [{ locale: 'fr', title: 'Titre', body: 'Corps' }]
					})
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.mail?.payload.items).toHaveLength(1);
		expect(plan.cursors).toEqual(new Map([['advisory', new Date('2026-03-05T10:00:00.000Z')]]));
	});

	it('skips a post with no translations at all', () => {
		const plan = planNotices(
			[
				subscriber([
					post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z'), translations: [] })
				])
			],
			OPTIONS
		)[0]!;

		expect(plan.mail).toBeNull();
		expect(plan.cursors).toEqual(new Map([['advisory', new Date('2026-03-01T10:00:00.000Z')]]));
	});

	it('labels a title that resolved by fallback', () => {
		const plan = planNotices(
			[
				subscriber(
					[
						post({
							id: 'a',
							publishedAt: new Date('2026-03-01T10:00:00Z'),
							translations: [{ locale: 'de', title: 'Nur Deutsch', body: 'Rumpf' }]
						})
					],
					'en'
				)
			],
			OPTIONS
		)[0]!;

		expect(plan.mail?.payload.items[0]?.title).toBe('Nur Deutsch');
		expect(plan.mail?.payload.items[0]?.isFallback).toBe(true);
		expect(plan.mail?.payload.items[0]?.fallbackLocale).toBe('de');
	});

	// `assertIsLocale` checks the compiled catalogs, so a disabled locale would render and its link
	// would 404.
	it('falls back to the default locale when the subscriber locale was disabled', () => {
		const plan = planNotices(
			[subscriber([post({ id: 'a', publishedAt: new Date('2026-03-01T10:00:00Z') })], 'en')],
			{ ...OPTIONS, enabledLocales: ['de'] }
		)[0]!;

		expect(plan.mail?.locale).toBe('de');
		expect(plan.mail?.payload.url).toBe('https://trust.example/de/subscribe/manage?token=tok');
	});

	it('returns no plan at all for a subscriber with no posts', () => {
		expect(planNotices([subscriber([])], OPTIONS)).toEqual([]);
	});
});
