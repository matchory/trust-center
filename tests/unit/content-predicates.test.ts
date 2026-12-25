import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sources = readdirSync('src', { recursive: true, encoding: 'utf8' })
	.filter((file) => file.endsWith('.ts') && !file.startsWith('lib/paraglide'))
	.map((file) => ({ file, text: readFileSync(`src/${file}`, 'utf8') }));

describe('what counts as published', () => {
	it.each([
		['answer.published', /eq\(\s*answer\.published,\s*true\s*\)/g, 'lib/server/content/answers.ts'],
		[
			'certification.published',
			/eq\(\s*certification\.published,\s*true\s*\)/g,
			'lib/server/content/certifications.ts'
		],
		[
			'control.published',
			/eq\(\s*control\.published,\s*true\s*\)/g,
			'lib/server/content/controls.ts'
		],
		[
			'postureStatement.published',
			/eq\(\s*postureStatement\.published,\s*true\s*\)/g,
			'lib/server/content/posture.ts'
		],
		[
			'subprocessor.published',
			/eq\(\s*subprocessor\.published,\s*true\s*\)/g,
			'lib/server/content/subprocessors.ts'
		],
		[
			'document.status',
			/eq\(\s*document\.status,\s*'published'\s*\)/g,
			'lib/server/content/documents.ts'
		],
		['document.tier', /eq\(\s*document\.tier,\s*'public'\s*\)/g, 'lib/server/content/documents.ts'],
		['answer.tier', /eq\(\s*answer\.tier,\s*'public'\s*\)/g, 'lib/server/content/answers.ts'],
		[
			'updatePost.publishedAt',
			/lte?\(\s*updatePost\.publishedAt|(?:published_at|\$\{updatePost\.publishedAt\})\s*<=?/g,
			'lib/server/content/updates.ts'
		]
	])('%s is compared in one place', (_name, pattern, owner) => {
		const found = sources.flatMap(({ file, text }) => [...text.matchAll(pattern)].map(() => file));
		expect(found).toEqual([owner]);
	});
});
