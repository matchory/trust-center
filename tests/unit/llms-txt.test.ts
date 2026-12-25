import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Heading, Link, Nodes } from 'mdast';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getLocale, overwriteGetLocale } from '../../src/lib/paraglide/runtime.js';
import { parseBranding } from '../../src/lib/server/content/branding';
import { renderLlmsTxt, type LlmsTxtContent } from '../../src/lib/server/content/llms-txt';

const NOW = new Date('2026-06-01T00:00:00Z');
const BASE = 'https://trust.example.com';
const originalGetLocale = getLocale;

beforeEach(() => overwriteGetLocale(() => 'en'));
afterEach(() => overwriteGetLocale(originalGetLocale));

const EMPTY: LlmsTxtContent = {
	baseUrl: BASE,
	locale: 'en',
	locales: ['de', 'en'],
	branding: parseBranding({ organizationName: 'Nordwind' }),
	shell: { sections: [], topics: [], hasGatedDocuments: false, mailOff: true },
	lastUpdated: null,
	certifications: [],
	posture: [],
	documents: [],
	controls: [],
	subprocessors: { current: [], former: [] },
	answers: [],
	updates: []
};

const render = (content: Partial<LlmsTxtContent>) => renderLlmsTxt({ ...EMPTY, ...content }, NOW);

const doc = (over: Partial<LlmsTxtContent['documents'][number]['documents'][number]>) => ({
	id: 'doc-1',
	slug: 'report',
	tier: 'public' as const,
	title: 'Report',
	summary: null,
	translationLocale: 'en',
	isTranslationFallback: false,
	file: {
		id: 'file-1',
		locale: 'en',
		version: 1,
		filename: 'report.pdf',
		sizeBytes: 10,
		sha256: 'x',
		validFrom: null,
		validUntil: null
	},
	isFileFallback: false,
	updatedAt: new Date('2026-05-04T00:00:00Z'),
	...over
});

const withDocuments = (...documents: ReturnType<typeof doc>[]): Partial<LlmsTxtContent> => ({
	shell: { ...EMPTY.shell, sections: ['documents'] },
	documents: [
		{
			id: 'c',
			slug: 'c',
			name: 'Reports',
			nameLocale: 'en',
			isNameFallback: false,
			documents
		}
	]
});

function nodes<T extends Nodes>(markdown: string, type: T['type']): T[] {
	const found: T[] = [];
	const walk = (node: Nodes) => {
		if (node.type === type) found.push(node as T);
		if ('children' in node) node.children.forEach((child) => walk(child as Nodes));
	};
	walk(unified().use(remarkParse).parse(markdown));
	return found;
}

describe('llms.txt', () => {
	it('opens with one title and a summary, and links to the other languages', () => {
		const body = render({});
		expect(body).toMatch(/^# Nordwind Trust Center\n\n> \S/);
		expect(nodes<Heading>(body, 'heading').filter((node) => node.depth === 1)).toHaveLength(1);
		expect(body).toContain(`[Deutsch](${BASE}/de/llms.txt)`);
		expect(body).not.toContain('/en/llms.txt');
		expect(body).toContain('Nothing has been published here yet.');
	});

	it('names no organisation nobody configured', () => {
		expect(render({ branding: parseBranding({}) })).toMatch(/^# Trust Center\n/);
	});

	it('opens with the operator’s heading and lead, in the language they were written for', () => {
		const branding = parseBranding({
			organizationName: 'Nordwind',
			homeTitle: { en: 'Security at Nordwind' },
			homeLead: { en: 'How we protect shipments.' }
		});
		expect(render({ branding })).toMatch(
			/^# Security at Nordwind\n\n> How we protect shipments\.\n/
		);
		expect(render({ branding, locale: 'de' })).toMatch(/^# Nordwind Trust Center\n/);
	});

	it('offers a download for a public document and only the request form for a gated one', () => {
		const body = render(
			withDocuments(doc({}), doc({ id: 'doc-2', slug: 'pentest', title: 'Pentest', tier: 'nda' }))
		);
		const [open, gated] = body.split('\n').filter((line) => line.startsWith('- '));
		expect(open).toContain(`[Report](${BASE}/en/documents#document-report): Public.`);
		expect(open).toContain(`[Download PDF](${BASE}/api/documents/file-1)`);
		expect(gated).toContain('NDA required.');
		expect(gated).toContain(`[Request access](${BASE}/en/request?document=doc-2)`);
		expect(gated).not.toContain('/api/documents');
	});

	it('says which language a text is in when the asked one is missing', () => {
		expect(
			render(withDocuments(doc({ isTranslationFallback: true, translationLocale: 'de' })))
		).toContain('Only available in German.');

		overwriteGetLocale(() => 'de');
		expect(
			render({
				...withDocuments(doc({ isTranslationFallback: true, translationLocale: 'en' })),
				locale: 'de'
			})
		).toContain('Nur auf Englisch verfügbar.');
	});

	it('says which language a linked file is in when the asked one is missing', () => {
		const body = render({
			certifications: [
				{
					id: 'c',
					slug: 'c',
					framework: 'SOC 2',
					issuer: null,
					scope: 'Hosting',
					scopeLocale: 'en',
					isScopeFallback: false,
					validFrom: null,
					validUntil: null,
					certificateFileId: 'file-1',
					certificateFallbackLocale: 'de'
				}
			],
			posture: [
				{
					id: 'p',
					slug: 'p',
					label: 'Report',
					statement: 'We publish it',
					status: 'none',
					link: {
						kind: 'document',
						documentId: 'doc-1',
						fileId: 'file-2',
						fileFallbackLocale: 'de',
						tier: 'public'
					},
					translationLocale: 'en',
					isTranslationFallback: false
				}
			]
		});
		expect(body).toContain(`(${BASE}/api/documents/file-1) Only available in German.`);
		expect(body).toContain(`(${BASE}/api/documents/file-2) Only available in German.`);
	});

	it('says which language the name of a group is in when the asked one is missing', () => {
		const name = { id: 'g', slug: 'g', name: 'Berichte', nameLocale: 'de' };
		const body = render({
			shell: { ...EMPTY.shell, sections: ['documents', 'controls', 'faq'] },
			documents: [{ ...name, isNameFallback: true, documents: [doc({})] }],
			controls: [{ ...name, isNameFallback: true, description: null, controls: [], inPlace: 0 }],
			answers: [{ ...name, isFallback: true, answers: [] }]
		});
		expect(body.match(/^### Berichte \(Only available in German\.\)$/gm)).toHaveLength(3);
	});

	it('keeps text an operator typed from becoming a heading, a link or HTML', () => {
		const plain = render(withDocuments(doc({ summary: 'x' })));
		const hostile = render(
			withDocuments(
				doc({
					title: 'A](https://evil.example) [b',
					summary: 'x\n\n# Not a heading\n\n[c](https://evil.example) <b>bold</b>'
				})
			)
		);
		expect(nodes<Heading>(hostile, 'heading')).toHaveLength(
			nodes<Heading>(plain, 'heading').length
		);
		expect(nodes(hostile, 'html')).toEqual([]);
		expect(nodes<Link>(hostile, 'link').map((node) => node.url)).toEqual(
			nodes<Link>(plain, 'link').map((node) => node.url)
		);
	});

	it('keeps the paragraphs and lines of an answer inside its question', () => {
		const body = render({
			shell: { ...EMPTY.shell, sections: ['faq'] },
			answers: [
				{
					slug: 'g',
					name: 'Security',
					nameLocale: 'en',
					isFallback: false,
					answers: [
						{
							id: 'a',
							slug: 'keys',
							tier: 'public',
							question: 'Who holds the keys?',
							answer: 'We do:\n- in Frankfurt\n\n# Always',
							translationLocale: 'en',
							isTranslationFallback: false
						}
					]
				}
			]
		});
		expect(body).toContain(`[Who holds the keys?](${BASE}/en/faq#question-keys)`);
		expect(nodes(body, 'listItem')).toHaveLength(1);
		expect(nodes<Heading>(body, 'heading').map((node) => node.depth)).toEqual([1, 2, 3]);
	});

	it('drops the link of a statement whose section is not shown', () => {
		const posture: LlmsTxtContent['posture'] = [
			{
				id: 'p',
				slug: 'p',
				label: 'Hosting',
				statement: 'In Germany',
				status: 'none',
				link: { kind: 'section', section: 'subprocessors' },
				translationLocale: 'en',
				isTranslationFallback: false
			}
		];
		expect(render({ posture })).toContain('- Hosting: In Germany.\n');
		expect(render({ posture, shell: { ...EMPTY.shell, sections: ['subprocessors'] } })).toContain(
			`In Germany. [Subprocessors](${BASE}/en/subprocessors)`
		);
	});

	it('offers the request form and the subscription only where the portal does', () => {
		expect(render({})).not.toMatch(/\/(request|subscribe)\b/);
		const shell = { ...EMPTY.shell, hasGatedDocuments: true };
		expect(render({ shell })).toContain(`[Request access](${BASE}/en/request)`);
	});
});
