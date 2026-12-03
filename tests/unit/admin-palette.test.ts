import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Both route groups and every component directory.
 *
 * The guard was written for the admin area, which is the only place the token
 * layer had reached. `PORTAL-VISUAL` extended the tokens to the portal, and the
 * portal is where the pattern this catches came from — `bg-emerald-50
 * text-emerald-900 ring-emerald-200` was the portal badge's whole styling.
 * `src/lib/components` rather than its three subdirectories, so a new
 * component directory is covered the day it appears rather than the day
 * somebody remembers this list.
 */
const ROOTS = ['src/routes/(admin)', 'src/routes/(portal)', 'src/lib/components'];

/**
 * Raw palette classes, arbitrary colour values, and the one token that is not
 * a page's to use.
 *
 * The palette entries are what make dark mode work: a page still saying
 * `bg-white` renders a white slab on a dark canvas. `text-ink-faint` is here
 * for a different reason — it clears 3:1 but not 4.5:1, so it belongs to
 * `::placeholder` and `:disabled` inside the primitives and must never carry
 * information (spec §2.2).
 *
 * The middle alternative is the portal's own version of the same mistake:
 * `bg-[var(--tc-surface,#fafafa)]` reads an operator colour straight into a
 * utility, which pins that surface to one theme — the fallback hex is a
 * light-mode value with no dark counterpart, and the branding namespace has no
 * ramp. Colour reaches a call site through a `--ui-` token or not at all.
 *
 * The lookbehind on the last alternative is what lets the primitives keep
 * `placeholder:text-ink-faint` and `disabled:text-ink-faint` while a bare
 * `text-ink-faint` anywhere — including in a primitive — still fails.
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
		// A glob that matches nothing passes every assertion below, which is the
		// way this guard dies quietly. 48 admin pages, 16 portal pages and 18
		// components exist at the time of writing — so 82, and a floor of 75
		// catches a broken glob without failing the day somebody merges two
		// pages into one. The per-root cases below are what catch a dropped
		// root, which a total alone cannot.
		expect(files.length).toBeGreaterThan(75);
	});

	// Both groups have to be in the set, not merely the union of them non-empty:
	// a root that stopped matching would otherwise hide behind the other one's
	// file count.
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
