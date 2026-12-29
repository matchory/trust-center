import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import CertificationPage from '../../src/routes/(admin)/admin/certifications/[id=uuid]/+page.svelte';
import DocumentPage from '../../src/routes/(admin)/admin/documents/[id=uuid]/+page.svelte';
import AnswerPage from '../../src/routes/(admin)/admin/faq/[id=uuid]/+page.svelte';
import PosturePage from '../../src/routes/(admin)/admin/posture/[id=uuid]/+page.svelte';
import SubprocessorPage from '../../src/routes/(admin)/admin/subprocessors/[id=uuid]/+page.svelte';
import UpdatePage from '../../src/routes/(admin)/admin/updates/[id=uuid]/+page.svelte';
import { askedToLeave, duringSave, editor, saveAll, unsaved } from './control-editor';
import { openSite, posts, visit, type SitePage } from './kit/site';

type Item = Record<string, unknown> & {
	translations: Record<string, string>[];
	updatedAt: Date;
};

const DATES = ['publishedAt', 'startedAt', 'endedAt', 'validFrom', 'validUntil'];

/** The one item that every page here shows, as the made-up server stores it. */
let item: Item;

const field = (name: string) => page.getByTestId(name);

/** Stores the changed texts of the languages and the changed settings, as they were posted. */
function save(form: FormData) {
	for (const name of form.getAll('_changed').map(String)) {
		const value = String(form.get(name) ?? '');
		const [key, locale] = name.split('.') as [string, string | undefined];
		if (locale) {
			const texts = item.translations.find((texts) => texts.locale === locale);
			if (texts) texts[key] = value;
			else item.translations.push({ locale, [key]: value });
		} else if (DATES.includes(key)) {
			item[key] = value ? new Date(`${value}Z`) : null;
		} else {
			item[key] = value;
		}
	}
	item.updatedAt = new Date(item.updatedAt.getTime() + 1000);
}

const site = (component: SitePage['component'], rest: () => object): SitePage => ({
	component,
	load: () => ({
		breadcrumb: 'Item',
		locale: 'en',
		locales: ['de', 'en'],
		defaultLocale: 'de',
		owners: [],
		history: [],
		documents: [],
		portalHref: null,
		address: 'https://trust.example.test/en#item',
		mailOff: true,
		...rest()
	}),
	actions: { save }
});

const CATEGORIES = [
	{ id: 'named', slug: 'named', names: { de: 'Benannt', en: 'Named' } },
	{ id: 'unnamed', slug: 'unnamed', names: {} }
];

const NOW = new Date('2026-06-01T12:00:00Z');

beforeAll(() =>
	openSite({
		'/admin/subprocessors/[id]': site(SubprocessorPage, () => ({
			subprocessor: item,
			countries: [{ code: 'DE', name: 'Germany' }]
		})),
		'/admin/faq/[id]': site(AnswerPage, () => ({
			answer: item,
			categories: CATEGORIES,
			referenceChoices: [],
			variantQuestionMax: 500,
			variantsMax: 20,
			referencesMax: 20,
			frameworkRefsMax: 20,
			showsRestrictedAnswers: false,
			portalPath: '/en/faq'
		})),
		'/admin/documents/[id]': site(DocumentPage, () => ({
			document: item,
			categories: CATEGORIES,
			groups: [],
			groupIds: [],
			liveGrantCount: 0,
			shownIn: [],
			maxUploadMb: 50,
			maxPdfPages: 100
		})),
		'/admin/certifications/[id]': site(CertificationPage, () => ({ certification: item })),
		'/admin/posture/[id]': site(PosturePage, () => ({ statement: item, shownOthers: 0 })),
		'/admin/updates/[id]': site(UpdatePage, () => ({
			post: item,
			subprocessors: [],
			now: NOW,
			mailOn: false
		}))
	})
);

async function open(route: string, settings: Record<string, unknown>) {
	item = {
		id: 'item',
		slug: 'item',
		published: true,
		translations: [],
		ownerStaffId: null,
		reviewIntervalDays: null,
		reviewedAt: null,
		updatedAt: new Date('2026-01-01T00:00:00Z'),
		...settings
	};
	await openStored(route);
}

/** By way of another page, or a page already open would not load again. */
async function openStored(route: string) {
	await visit('/elsewhere');
	await visit(`/admin/${route}/item`);
}

const saysLive = (live: boolean) =>
	expect
		.poll(() => editor.save.query()?.textContent)
		.toEqual(live ? expect.stringContaining('live') : expect.not.stringContaining('live'));

async function discard() {
	await editor.discard.click();
	await expect.element(editor.bar).not.toBeInTheDocument();
}

/** `texts` in one language make the item live; `other` is a field that does not. */
async function followsTheTexts(texts: string[], other: () => Promise<unknown>) {
	for (const [index, name] of texts.entries()) {
		if (index > 0) await saysLive(false);
		await field(name).fill('A text');
	}
	await saysLive(true);
	await field(texts.at(-1)!).fill('  ');
	await saysLive(false);
	await field(texts.at(-1)!).fill('A text');
	await saysLive(true);

	await discard();
	await other();
	await saysLive(false);

	for (const name of texts) await field(name).fill('A text');
	await duringSave(other);
	await expect.element(field(texts[0]!)).toHaveValue('A text');
	await expect.element(editor.bar).not.toBeInTheDocument();
	await field(texts[0]!).fill('Another text');
	await saysLive(true);
}

describe('the subprocessor editor', () => {
	beforeEach(() =>
		open('subprocessors', {
			name: 'Acme',
			legalEntity: 'Acme GmbH',
			country: 'DE',
			region: 'Berlin',
			domain: null,
			logo: null,
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null,
			coverage: null
		})
	);

	test('says that a save makes it live once both texts are there', () =>
		followsTheTexts(['translation-purpose-en', 'translation-datacategories-en'], () =>
			field('subprocessor-region').fill('Hamburg')
		));
});

describe('the answer editor', () => {
	beforeEach(() =>
		open('faq', {
			tier: 'public',
			categoryId: 'named',
			references: [],
			frameworkRefs: [],
			variants: [],
			autoSendApprovedAt: null,
			state: {
				freshness: 'fresh',
				published: true,
				changedSinceReview: false,
				autoSend: false
			}
		})
	);

	test('says that a save makes it live once question and answer are there', () =>
		followsTheTexts(['translation-question-en', 'translation-answer-en'], () =>
			field('answer-review-interval').fill('30')
		));

	test('goes by the tier and the category picked', async () => {
		item.translations = [{ locale: 'de', question: 'Frage', answer: 'Antwort' }];
		await openStored('faq');
		await field('answer-tier').selectOptions('nda');
		await saysLive(false);
		await field('answer-tier').selectOptions('public');
		await expect.element(editor.bar).not.toBeInTheDocument();
		await field('answer-category').selectOptions('unnamed');
		await saysLive(false);
		await discard();
		await field('answer-review-interval').fill('30');
		await saysLive(true);
	});
});

describe('the document editor', () => {
	beforeEach(() =>
		open('documents', {
			status: 'published',
			tier: 'public',
			categoryId: 'named',
			pinPosition: null,
			files: []
		})
	);

	test('says that a save makes it live once it has a title', () =>
		followsTheTexts(['translation-title-en'], () =>
			field('translation-summary-en').fill('A summary')
		));

	test('goes by the category picked', async () => {
		item.translations = [{ locale: 'de', title: 'Titel' }];
		await openStored('documents');
		await field('document-category').selectOptions('unnamed');
		await saysLive(false);
		await discard();
		await field('translation-summary-en').fill('A summary');
		await saysLive(true);
	});
});

describe('the certification editor', () => {
	beforeEach(() =>
		open('certifications', {
			framework: 'ISO 27001',
			issuer: null,
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null
		})
	);

	test('says that a save makes it live once it has a scope', () =>
		followsTheTexts(['translation-scope-en'], () => field('certification-issuer').fill('A body')));
});

describe('the posture editor', () => {
	beforeEach(() =>
		open('posture', {
			status: 'none',
			linkKind: 'none',
			linkDocumentId: null,
			linkSection: null,
			linkUrl: null
		})
	);

	test('says that a save makes it live once both texts are there', () =>
		followsTheTexts(['translation-label-en', 'translation-statement-en'], () =>
			field('posture-status-current').click()
		));

	test('shows the field of the link kind picked', async () => {
		const shows = async (kind: 'url' | 'section' | 'none') => {
			for (const other of ['url', 'section', 'document'] as const) {
				const target = expect.element(field(`posture-link-${other}`));
				if (other === kind) await target.toBeVisible();
				else await target.not.toBeVisible();
			}
		};
		await shows('none');
		await field('posture-link-kind-url').click();
		await shows('url');
		await discard();
		await shows('none');

		await field('posture-link-kind-url').click();
		await saveAll();
		await shows('url');
		await field('posture-status-current').click();
		await duringSave(() => field('posture-link-kind-section').click());
		await unsaved('Link');
		await shows('section');
		await discard();
		await shows('url');
	});
});

describe('the update editor', () => {
	const date = field('update-published-at');
	const published = (publishedAt: string | null) =>
		open('updates', {
			kind: 'advisory',
			publishedAt: publishedAt && new Date(publishedAt),
			subprocessors: []
		});
	beforeEach(() => published('2026-05-01T08:30:15.500Z'));

	test('says that a save makes it live once both texts are there', () =>
		followsTheTexts(['translation-title-en', 'translation-body-en'], () =>
			field('update-kind').selectOptions('document')
		));

	test('goes by the date typed', async () => {
		await published(null);
		await field('translation-title-en').fill('A title');
		await field('translation-body-en').fill('A text');
		await saysLive(false);
		await date.fill('2026-05-02T09:00');
		await saysLive(true);
		await date.fill('2099-01-01T09:00');
		await saysLive(false);
		await discard();
		await expect.element(date).toHaveValue('');
		await field('translation-title-en').fill('A title');
		await field('translation-body-en').fill('A text');
		await saysLive(false);
	});

	test('previews what is typed, and after a discard what is stored', async () => {
		const previews = (text: string) =>
			expect.poll(() => field('update-preview-en').query()?.textContent).toContain(text);
		await field('translation-title-en').fill('Typed');
		await field('translation-body-en').fill('One\nTwo');
		await previews('Typed');
		await previews('One\nTwo');
		await saveAll();
		await previews('Typed');
		await field('translation-title-en').fill('Not kept');
		await previews('Not kept');
		await discard();
		await previews('Typed');
	});

	test('asks before a save only where the date was changed', async () => {
		item.translations = [{ locale: 'de', title: 'Titel', body: 'Text' }];
		await openStored('updates');
		const asked = askedToLeave(false);

		await date.fill('');
		await editor.save.click();
		await expect.poll(() => asked.mock.calls.length).toBe(1);
		expect(asked.mock.lastCall?.[0]).toContain('loses its date');
		await date.fill('2099-01-01T09:00');
		await editor.save.click();
		await expect.poll(() => asked.mock.calls.length).toBe(2);
		expect(asked.mock.lastCall?.[0]).toContain('leaves the portal until its new date');
		expect(posts).toHaveLength(0);

		await date.fill('2026-05-01T08:30');
		await field('translation-title-en').fill('A title');
		await saveAll();
		expect(posts[0]!.fields._changed).toEqual(['title.en']);
		await date.fill('2026-05-02T09:00');
		await saveAll();
		expect(asked).toHaveBeenCalledTimes(2);
	});
});
