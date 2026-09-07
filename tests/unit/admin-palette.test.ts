import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src/routes/(admin)', 'src/lib/components/ui', 'src/lib/components/admin'];

/**
 * Raw palette classes, and the one token that is not a page's to use.
 *
 * The palette entries are what make dark mode work: a page still saying
 * `bg-white` renders a white slab on a dark canvas. `text-ink-faint` is here
 * for a different reason — it clears 3:1 but not 4.5:1, so it belongs to
 * `::placeholder` and `:disabled` inside the primitives and must never carry
 * information (spec §2.2).
 *
 * The lookbehind on that last alternative is what lets the primitives keep
 * `placeholder:text-ink-faint` and `disabled:text-ink-faint` while a bare
 * `text-ink-faint` anywhere — including in a primitive — still fails.
 */
const FORBIDDEN =
	/\b(?:bg-white|bg-black|(?:bg|text|border|divide|ring)-(?:neutral|gray|slate|zinc|stone|red|amber|green|blue|emerald|yellow)-\d{2,3})\b|(?<![:\w-])text-ink-faint\b/;

const files = ROOTS.flatMap((root) =>
	globSync(`${root}/**/*.svelte`, { cwd: fileURLToPath(new URL('../..', import.meta.url)) }).map(
		(relative) => ({
			relative,
			source: readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')
		})
	)
);

describe('the admin area uses the token layer and nothing else', () => {
	it('found the files it is meant to be guarding', () => {
		// A glob that matches nothing passes every assertion below, which is the
		// way this guard dies quietly. 53 admin `.svelte` files exist before this
		// work, less FormField, plus the ten primitives — so 62, and a floor of
		// 55 catches a broken glob without breaking on the next page added.
		expect(files.length).toBeGreaterThan(55);
	});

	it.each(files.map((file) => [file.relative, file.source]))('%s', (relative, source) => {
		const offenders = source
			.split('\n')
			.map((line, index) => [index + 1, line] as const)
			.filter(([, line]) => FORBIDDEN.test(line))
			.map(([number, line]) => `${relative}:${number} ${line.trim()}`);

		expect(offenders).toEqual([]);
	});

	// `Textarea` renders no children, so `<Textarea>{value}</Textarea>` produces an
	// EMPTY field and discards the content. Eleven call sites did exactly that
	// during migration; every one was a translation editor, so it was data loss —
	// open the editor, save for any other reason, and the stored text is gone. Where
	// the field was `required` it also blocked submission with no message.
	//
	// Nothing else catches it: `pnpm check` does not flag unrendered children, the
	// palette regex only reads classes, and the content-editor e2e specs fill every
	// field before saving, so they never assert that stored content renders back.
	// Content belongs in `value={…}`.
	it.each(files.map((file) => [file.relative, file.source]))(
		'%s gives Textarea no children',
		(relative, source) => {
			expect(source.includes('</Textarea'), `${relative} passes children to Textarea`).toBe(false);
		}
	);
});
