import { coversRegular } from '#lib/font-faces.ts';
import { contrastRatio, MIN_SURFACE_LUMINANCE, WCAG_AA_TEXT } from '#lib/contrast.ts';
import {
	accentRamp,
	DARK_ACCENT_MAX_LUMINANCE,
	DARK_ACCENT_MIN_LUMINANCE,
	fontFaceUrl,
	luminance,
	parseHex,
	toHex,
	withLuminance,
	type Branding
} from './branding';

/* The action colour is the background of the one main button per screen
 * (spec 2026-12-02-portal-design-and-theme §4.3). Unlike the accent it is never
 * a link colour, so it is not darkened to a luminance ceiling: an operator's
 * bright orange stays orange and the ink is chosen to suit it instead. */

export interface ActionRamp {
	action: string;
	actionHover: string;
	actionInk: string;
}

const WHITE = '#ffffff';
/** Same stack as `--ui-font-portal` in app.css: an operator face falls back to the product's. */
const PRODUCT_FONT_STACK =
	"'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif";
const DARK_ACTION_INK = '#0e1116';

const MIN_INK_CONTRAST = 7;

/** Candidate hovers in order of preference; the first that keeps the ink legible wins. */
function lightHoverCandidates(action: string): string[] {
	const rgb = parseHex(action);
	const lum = luminance(rgb);
	const darker = toHex(withLuminance(rgb, lum >= 0.045 ? lum * 0.68 : lum + 0.03));
	// Darkening lowers contrast under dark ink, so lightening is the way out.
	const lighter = toHex(withLuminance(rgb, Math.min(0.95, lum + 0.11)));
	return [darker, lighter];
}

function lightRamp(action: string, inkColor: string): ActionRamp | null {
	// Whichever of ink and white reads better; on a tie the operator's ink stays first,
	// because the sort is stable and keeps `inkColor` ahead of white.
	const inks = [inkColor, WHITE].sort(
		(a, b) => contrastRatio(action, b) - contrastRatio(action, a)
	);

	for (const actionInk of inks) {
		if (contrastRatio(action, actionInk) < WCAG_AA_TEXT) continue;
		// The hover is re-checked against the chosen ink: a hover that drops below
		// 4.5:1 is a button whose label becomes unreadable on pointer-over.
		const actionHover = lightHoverCandidates(action).find(
			(hover) => hover !== action && contrastRatio(hover, actionInk) >= WCAG_AA_TEXT
		);
		if (actionHover) return { action, actionHover, actionInk };
	}

	return null;
}

function darkRamp(source: string): ActionRamp {
	const rgb = parseHex(source);
	const action = withLuminance(
		rgb,
		Math.min(Math.max(luminance(rgb), DARK_ACCENT_MIN_LUMINANCE), DARK_ACCENT_MAX_LUMINANCE)
	);
	return {
		action: toHex(action),
		actionHover: toHex(withLuminance(action, luminance(action) + 0.11)),
		actionInk: DARK_ACTION_INK
	};
}

/**
 * Null when no ink reaches 4.5:1 on the colour, which the settings screen
 * turns into a refusal. With no `actionColor` the button follows the accent.
 */
export function actionRamp(
	branding: Pick<Branding, 'primaryColor' | 'actionColor' | 'inkColor'>
): { light: ActionRamp; dark: ActionRamp } | null {
	const lightSource = branding.actionColor ?? accentRamp(branding.primaryColor).light.accent;
	const light = lightRamp(lightSource.toLowerCase(), branding.inkColor.toLowerCase());
	if (!light) return null;

	return { light, dark: darkRamp(branding.actionColor ?? branding.primaryColor) };
}

export type ThemeIssue = {
	field: 'actionColor' | 'surfaceColor' | 'inkColor';
	reason: 'action-contrast' | 'surface-too-dark' | 'ink-contrast';
};

/**
 * Not called from `parseBranding`: a value saved before these rules existed
 * must keep parsing and rendering, so the settings screen reports instead.
 */
export function themeIssues(branding: Branding): ThemeIssue[] {
	const issues: ThemeIssue[] = [];

	if (luminance(parseHex(branding.surfaceColor)) < MIN_SURFACE_LUMINANCE) {
		issues.push({ field: 'surfaceColor', reason: 'surface-too-dark' });
	}
	if (
		contrastRatio(branding.inkColor, branding.surfaceColor) < MIN_INK_CONTRAST ||
		contrastRatio(branding.inkColor, WHITE) < MIN_INK_CONTRAST
	) {
		issues.push({ field: 'inkColor', reason: 'ink-contrast' });
	}
	if (actionRamp(branding) === null) {
		issues.push({ field: 'actionColor', reason: 'action-contrast' });
	}

	return issues;
}

const FORMAT_HINT: Record<string, string> = {
	'font/woff2': 'woff2',
	'font/woff': 'woff',
	'font/ttf': 'truetype',
	'font/otf': 'opentype'
};

/**
 * One rule per stored face, at the weight (or, for a variable face, the weight
 * range) and the style read from its file. The URL is versioned by the file's
 * hash (`fontFaceUrl`) and same-origin, which is all `font-src 'self'` allows.
 */
export function fontFaceCss(faces: Branding['fontFaces']): string {
	// The body face (400, upright) is what the others hang off: without it they
	// would apply to nothing but headings beside a body in the fallback face,
	// so none are declared.
	if (!faces.some(coversRegular)) return '';

	let css = '';
	// Everything written into the CSS is a number, one of two literals or the
	// URL built from them and a hex digest, all validated by the schema: nothing
	// an operator typed reaches this text.
	for (const face of faces) {
		const format = FORMAT_HINT[face.contentType];
		const { min, max } = face.weight;
		css +=
			`\n@font-face {\n` +
			`\tfont-family: 'Operator';\n` +
			`\tfont-weight: ${min === max ? min : `${min} ${max}`};\n` +
			`\tfont-style: ${face.style === 'italic' ? 'italic' : 'normal'};\n` +
			`\tfont-display: swap;\n` +
			`\tsrc: url(${fontFaceUrl(face)})` +
			(format ? ` format('${format}');\n` : `;\n`) +
			`}\n`;
	}

	return css;
}

/**
 * Served from /branding.css rather than inlined in a <style> tag, which is the
 * only reason the Content-Security-Policy can keep style-src at 'self' with no
 * unsafe-inline. Colours are validated as six-digit hex above, so nothing here
 * can close the declaration block.
 *
 * Two blocks, and the second one's selector is doubled on purpose.
 *
 * **Why `:root:root`.** SvelteKit builds a page's `<head>` with the components'
 * own `svelte:head` output *before* its bundled stylesheet links (`Head.build`
 * in @sveltejs/kit), so the `<link>` to this file loads *before* `app.css` —
 * and on equal specificity the later sheet wins. A plain `:root` here would
 * therefore be discarded by `app.css`'s own `:root`, silently and only in
 * production order. `:root:root` scores (0,2,0) and wins whatever the order.
 *
 * **Why the ramp layer and not `--ui-accent`.** `app.css` re-aliases
 * `--ui-accent` under two dark selectors that also score (0,2,0), so an
 * override of the *active* token would be dropped in dark mode. Overriding the
 * `--ui-light-*` / `--ui-dark-*` ramp instead leaves the mode switch where it
 * belongs, in `app.css`, with no duplicated selector logic and no JavaScript.
 *
 * **Why only these tokens.** The operator's colours own the light theme —
 * canvas and ink come straight from `surfaceColor` and `inkColor`, as they did
 * when the portal read `--tc-surface` directly. The dark theme deliberately
 * does *not*: `surfaceColor` and `inkColor` are independently free-form, so a
 * palette chosen for a light page (dark ink on a pale surface) inverts into an
 * unreadable dark mode, and there is no way to tell from two hex values which
 * way round an operator meant them. Dark mode therefore comes from the token
 * layer, plus the accent — the one operator colour that *can* be carried
 * across, because it is derived rather than used as given.
 *
 * The admin area loads none of this: see `(admin)/admin/+layout.server.ts`.
 */
export function brandingCss(branding: Branding): string {
	const ramp = accentRamp(branding.primaryColor);
	// Null for an action colour saved before validation existed: emit nothing and
	// let app.css's defaults apply rather than a button nobody can read.
	const action = actionRamp(branding);

	return (
		`:root {\n` +
		`\t--tc-primary: ${branding.primaryColor};\n` +
		`\t--tc-surface: ${branding.surfaceColor};\n` +
		`\t--tc-ink: ${branding.inkColor};\n` +
		`}\n\n` +
		`:root:root {\n` +
		`\t--ui-light-canvas: var(--tc-surface);\n` +
		`\t--ui-light-ink: var(--tc-ink);\n\n` +
		`\t--ui-light-accent: ${ramp.light.accent};\n` +
		`\t--ui-light-accent-hover: ${ramp.light.accentHover};\n` +
		`\t--ui-light-accent-ink: ${ramp.light.accentInk};\n` +
		`\t--ui-light-accent-surface: ${ramp.light.accentSurface};\n\n` +
		`\t--ui-dark-accent: ${ramp.dark.accent};\n` +
		`\t--ui-dark-accent-hover: ${ramp.dark.accentHover};\n` +
		`\t--ui-dark-accent-ink: ${ramp.dark.accentInk};\n` +
		`\t--ui-dark-accent-surface: ${ramp.dark.accentSurface};\n` +
		(action
			? `\n\t--ui-light-action: ${action.light.action};\n` +
				`\t--ui-light-action-hover: ${action.light.actionHover};\n` +
				`\t--ui-light-action-ink: ${action.light.actionInk};\n\n` +
				`\t--ui-dark-action: ${action.dark.action};\n` +
				`\t--ui-dark-action-hover: ${action.dark.actionHover};\n` +
				`\t--ui-dark-action-ink: ${action.dark.actionInk};\n`
			: '') +
		`\n\t--ui-radius: ${branding.cornerStyle === 'crisp' ? '4px' : '8px'};\n` +
		`\t--ui-body-weight: ${branding.bodyWeight === 'light' ? 300 : 400};\n` +
		(branding.fontFaces.some(coversRegular)
			? `\t--ui-font-portal: 'Operator', ${PRODUCT_FONT_STACK};\n`
			: '') +
		`}\n` +
		fontFaceCss(branding.fontFaces)
	);
}

const FONT_SIGNATURES: [string, number[]][] = [
	['font/woff2', [0x77, 0x4f, 0x46, 0x32]],
	['font/woff', [0x77, 0x4f, 0x46, 0x46]],
	['font/ttf', [0x00, 0x01, 0x00, 0x00]],
	['font/otf', [0x4f, 0x54, 0x54, 0x4f]]
];

/**
 * The type of an uploaded font, decided by its first four bytes alone. The
 * filename and the browser-supplied type are both operator-controlled strings;
 * the stored `contentType` is later served verbatim under `nosniff`, so it must
 * come from the bytes or a mislabelled file is served as whatever it claims.
 */
export function sniffFontType(
	bytes: Uint8Array
): 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf' | null {
	for (const [type, signature] of FONT_SIGNATURES) {
		if (bytes.length >= 4 && signature.every((byte, index) => bytes[index] === byte)) {
			return type as 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf';
		}
	}
	return null;
}

/**
 * The type of an uploaded logo, decided by its bytes as a typeface's is: the
 * stored type is served verbatim under `nosniff`, so a browser-declared type
 * would let a file be served as whatever its uploader claimed. PNG and WebP
 * by their signatures; SVG by its text starting, after an optional byte-order
 * mark, XML declaration, comments and doctype, with an `<svg` element. An SVG
 * is stored as it came: it is only ever served with the stored-bytes CSP,
 * whose sandbox keeps any script in it from running (`portal-logo` holds this).
 */
export function sniffLogoType(
	bytes: Uint8Array
): 'image/png' | 'image/webp' | 'image/svg+xml' | null {
	const at = (offset: number, signature: number[]) =>
		bytes.length >= offset + signature.length &&
		signature.every((byte, index) => bytes[offset + index] === byte);

	if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
	// "RIFF", four bytes of length, "WEBP".
	if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';

	const head = new TextDecoder('utf-8', { fatal: false })
		.decode(bytes.subarray(0, 4096))
		.replace(/^\ufeff/, '');
	return startsAsSvg(head) ? 'image/svg+xml' : null;
}

/**
 * Step by step rather than one pattern: a repeated group around a comment can
 * split a run of comments in exponentially many ways, so 4 KB of them would
 * have held the process.
 */
function startsAsSvg(head: string): boolean {
	let rest = head
		.trimStart()
		.replace(/^<\?xml[^>]*>/i, '')
		.trimStart();
	for (;;) {
		if (rest.startsWith('<!--')) {
			const end = rest.indexOf('-->', 4);
			if (end === -1) return false;
			rest = rest.slice(end + 3).trimStart();
			continue;
		}
		const doctype = /^<!DOCTYPE[^>]*>/i.exec(rest);
		if (!doctype) return /^<svg[\s>]/i.test(rest);
		rest = rest.slice(doctype[0].length).trimStart();
	}
}
