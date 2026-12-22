import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src/routes/(admin)', 'src/routes/(portal)', 'src/lib/components'];

/**
 * `--tc-` values have no dark counterpart. `text-ink-faint` misses 4.5:1, so only placeholders and
 * disabled fields may use it, which the lookbehind lets through.
 */
const FORBIDDEN =
	/\b(?:bg-white|bg-black|(?:bg|text|border|divide|ring)-(?:neutral|gray|slate|zinc|stone|red|amber|green|blue|emerald|yellow)-\d{2,3})\b|(?:bg|text|border|divide|ring|outline|fill|stroke)-\[[^\]]*#[0-9a-fA-F]{3,8}|(?<![:\w-])text-ink-faint\b/;

const files = ROOTS.flatMap((root) =>
	globSync(`${root}/**/*.svelte`, { cwd: fileURLToPath(new URL('../..', import.meta.url)) }).map(
		(relative) => ({
			relative,
			source: readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')
		})
	)
);

describe('the admin area and the portal use the token layer and nothing else', () => {
	it('found the files it is meant to be guarding', () => {
		// A glob that matches nothing would pass every assertion below.
		expect(files.length).toBeGreaterThan(75);
	});

	it.each(ROOTS)('covers %s', (root) => {
		expect(files.some((file) => file.relative.startsWith(root))).toBe(true);
	});

	it.each(files.map((file) => [file.relative, file.source]))('%s', (relative, source) => {
		const offenders = source
			.split('\n')
			.map((line, index) => [index + 1, line] as const)
			.filter(([, line]) => FORBIDDEN.test(line))
			.map(([number, line]) => `${relative}:${number} ${line.trim()}`);

		expect(offenders).toEqual([]);
	});

	// `Textarea` renders no children: text passed as one is lost on the next save, and `pnpm check`
	// does not flag it.
	it.each(files.map((file) => [file.relative, file.source]))(
		'%s gives Textarea no children',
		(relative, source) => {
			expect(source.includes('</Textarea'), `${relative} passes children to Textarea`).toBe(false);
		}
	);
});
