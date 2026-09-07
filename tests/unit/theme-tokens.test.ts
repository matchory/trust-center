import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/**
 * The body of the block whose header text appears first, brace-counted rather
 * than matched to the next `}` — the media query wraps a second block, and a
 * non-counting match would truncate at the inner one.
 *
 * Callers pass the trailing ` {`, and must. `@custom-variant` names
 * `[data-theme='dark']` twice before the real selector appears, so a header of
 * just `[data-theme='dark']` matches that line and the search for `{` runs on
 * to `@theme inline {` — returning the alias block, which then passes the
 * dark-selector assertion by being compared against itself.
 */
function block(header: string): string {
	const start = css.indexOf(header);
	if (start === -1) throw new Error(`no block found for ${header}`);

	const open = css.indexOf('{', start);
	let depth = 0;

	for (let i = open; i < css.length; i++) {
		if (css[i] === '{') depth++;
		else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
	}

	throw new Error(`unterminated block for ${header}`);
}

function declarations(body: string): Map<string, string> {
	const found = body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+);/g);
	// noUncheckedIndexedAccess types every capture group as possibly undefined;
	// the regex guarantees both groups whenever a match exists at all.
	return new Map([...found].map(([, name, value]) => [name!, value!.trim()]));
}

const aliases = declarations(block('@theme inline'));
const root = declarations(block(':root {'));
const explicitDark = declarations(block("[data-theme='dark'] {"));
const systemDark = declarations(block(":root:not([data-theme='light']) {"));

describe('the token layer', () => {
	// A bare `@theme` inlines each value into the generated utility, so
	// `bg-canvas` becomes a literal hex and redefining the property under a dark
	// selector repaints nothing. This is the whole mechanism (spec §2.1).
	it('uses @theme inline and never a bare @theme', () => {
		expect(css).toContain('@theme inline');
		expect(css).not.toMatch(/@theme\s+\{/);
	});

	it('declares eighteen colour aliases, each pointing at a --ui- property', () => {
		expect(aliases.size).toBe(18);

		for (const [name, value] of aliases) {
			expect(name).toMatch(/^--color-/);
			expect(value).toMatch(/^var\(--ui-[a-z-]+\)$/);
		}
	});

	// `--tc-*` is the operator's namespace: brandingCss() declares --tc-primary,
	// --tc-surface and --tc-ink at :root, and app.css loads next to
	// /branding.css on every portal page (spec §2.1).
	it('never claims a name in the branding namespace', () => {
		expect(css).not.toMatch(/--tc-/);
	});

	it('gives every alias target a light ramp, a dark ramp and a light default', () => {
		for (const value of aliases.values()) {
			const token = value.slice('var('.length, -1);
			const bare = token.replace('--ui-', '');

			expect(root.has(`--ui-light-${bare}`), `${token} has no light ramp`).toBe(true);
			expect(root.has(`--ui-dark-${bare}`), `${token} has no dark ramp`).toBe(true);
			expect(root.get(token)).toBe(`var(--ui-light-${bare})`);
		}
	});

	// The two dark selectors cannot be one block — CSS has no way to share a
	// declaration list across a bare selector and one inside a media query. What
	// keeps them from drifting is that neither contains a literal: both are
	// nothing but aliases onto the single ramp declared in :root.
	it.each([
		['the explicit dark selector', explicitDark],
		['the prefers-color-scheme selector', systemDark]
	])('%s aliases every token and states no colour of its own', (_label, dark) => {
		const targets = [...aliases.values()].map((value) => value.slice('var('.length, -1));

		expect([...dark.keys()].sort()).toEqual([...targets].sort());

		for (const [name, value] of dark) {
			expect(value).toBe(`var(--ui-dark-${name.replace('--ui-', '')})`);
		}
	});

	it('states every literal colour exactly once, in :root', () => {
		for (const [name, value] of root) {
			const isRamp = name.startsWith('--ui-light-') || name.startsWith('--ui-dark-');
			expect(/#[0-9a-f]{3,8}/i.test(value), `${name} is a literal outside a ramp`).toBe(isRamp);
		}
	});
});
