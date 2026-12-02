import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { setting } from '../db/schema';

export const BRANDING_SETTING_KEY = 'branding';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const httpsUrl = z.string().url().startsWith('https://');

const logoContentType = z.enum(['image/png', 'image/svg+xml', 'image/webp']);
const fontFile = z.object({
	storageKey: z.string(),
	contentType: z.string(),
	sha256: z.string()
});

const schema = z.object({
	organizationName: z.string().min(1).max(120).default('Trust Center'),
	primaryColor: hexColor.default('#1c6b80'),
	surfaceColor: hexColor.default('#ffffff'),
	inkColor: hexColor.default('#14181f'),
	// Null means "use the accent": the action colour is optional so a value
	// stored before it existed keeps rendering exactly as it did.
	actionColor: hexColor.nullable().default(null),
	cornerStyle: z.enum(['crisp', 'soft']).default('soft'),
	bodyWeight: z.enum(['light', 'regular']).default('regular'),
	fonts: z.partialRecord(z.enum(['300', '400', '500', '600', '700']), fontFile).default({}),
	logoStorageKey: z.string().nullable().default(null),
	logoContentType: logoContentType.nullable().default(null),
	darkLogoStorageKey: z.string().nullable().default(null),
	darkLogoContentType: logoContentType.nullable().default(null),
	imprintUrl: httpsUrl.nullable().default(null),
	privacyUrl: httpsUrl.nullable().default(null),
	contactEmail: z.string().email().nullable().default(null),
	securityContactEmail: z.string().email().nullable().default(null),
	vulnerabilityPolicyUrl: httpsUrl.nullable().default(null),
	statusPageUrl: httpsUrl.nullable().default(null),
	// Declared only; setBranding does not write it yet.
	savedAt: z.string().datetime().nullable().default(null)
});

export type Branding = z.infer<typeof schema>;

/** Throws on invalid input rather than silently defaulting: a stored value
 * that fails validation is a configuration error an operator must see. */
export function parseBranding(value: unknown): Branding {
	return schema.parse(value ?? {});
}

export async function getBranding(db: Db): Promise<Branding> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, BRANDING_SETTING_KEY))
		.limit(1);

	return parseBranding(row?.value);
}

export async function setBranding(db: Db, values: Branding): Promise<void> {
	await db
		.insert(setting)
		.values({ key: BRANDING_SETTING_KEY, value: values })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: values, updatedAt: new Date() }
		});
}

/* ── The accent ramp ─────────────────────────────────────────────────────────
 *
 * `--tc-primary` is one free-form hex; the token layer wants four accent
 * tokens per theme, in both a light and a dark ramp. Deriving all eight here
 * — server-side, deterministically, from that one hex — is what leaves
 * exactly one accent in the system rather than two that disagree
 * (spec `2026-09-06-admin-visual-design.md` §9).
 *
 * Everything below works in linear-light sRGB, because relative luminance is
 * linear there: scaling all three channels by k scales luminance by exactly k,
 * and blending toward white by t raises luminance by exactly t·(1−L). Both
 * operations are therefore closed-form rather than a search, and the first
 * preserves chromaticity exactly — a darkened brand colour keeps its hue.
 */

/** Linear-light sRGB, each channel 0…1. */
type Linear = [number, number, number];

function toLinear(byte: number): number {
	const channel = byte / 255;
	return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function toByte(linear: number): number {
	const clamped = Math.min(1, Math.max(0, linear));
	const channel = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
	return Math.round(channel * 255);
}

/** The schema validates six-digit hex, so no parse here can produce NaN. */
export function parseHex(hex: string): Linear {
	return [
		toLinear(Number.parseInt(hex.slice(1, 3), 16)),
		toLinear(Number.parseInt(hex.slice(3, 5), 16)),
		toLinear(Number.parseInt(hex.slice(5, 7), 16))
	];
}

export function toHex(rgb: Linear): string {
	return `#${rgb.map((channel) => toByte(channel).toString(16).padStart(2, '0')).join('')}`;
}

export function luminance(rgb: Linear): number {
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/**
 * The single colour operation: move a colour to a target relative luminance.
 *
 * Downward it is a multiply, which holds hue and saturation exactly. Upward it
 * cannot be — a black brand colour has nothing to scale — so it blends toward
 * white, which is why a near-black brand's dark-mode accent comes out grey
 * rather than tinted. That is the honest answer for a colour with no hue.
 *
 * Neither branch can divide by zero: the multiply runs only when
 * `current > target ≥ 0`, and the blend only when `current < target ≤ 0.87`.
 */
export function withLuminance(rgb: Linear, target: number): Linear {
	const current = luminance(rgb);

	if (current > target) {
		const factor = target / current;
		return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
	}

	const blend = (target - current) / (1 - current);
	return [
		rgb[0] + blend * (1 - rgb[0]),
		rgb[1] + blend * (1 - rgb[1]),
		rgb[2] + blend * (1 - rgb[2])
	];
}

/* `--ui-accent` is a link colour on a panel *and* a button background under
   `--ui-accent-ink`, so one hex has to satisfy both — and only a dark one can.
   0.13 is 6.0:1 against white, which leaves `--ui-accent-ink: #ffffff` far
   clear of 4.5:1 for any operator hex, and keeps accent text on
   `--ui-accent-surface` (0.87 ≈ 5.1:1 against it) legible too. The cost is
   that a bright brand colour is darkened to get there; the operator's exact
   value stays readable as `--tc-primary`. */
const LIGHT_ACCENT_MAX_LUMINANCE = 0.13;
const LIGHT_ACCENT_SURFACE_LUMINANCE = 0.87;

/* Dark mode inverts the problem: the default `#171717` is invisible on
   `#0e1116`, so the accent is lifted into a band bright enough to read as text
   on the dark panel (0.30 ≈ 5.9:1) and dark enough to carry near-black ink
   (0.55 ≈ 10.8:1 under `#0e1116`). */
export const DARK_ACCENT_MIN_LUMINANCE = 0.3;
export const DARK_ACCENT_MAX_LUMINANCE = 0.55;
const DARK_ACCENT_SURFACE_LUMINANCE = 0.025;

export interface AccentRamp {
	accent: string;
	accentHover: string;
	accentInk: string;
	accentSurface: string;
}

/**
 * Both ramps of accent tokens for one operator colour. Exported for the unit
 * test, which recomputes WCAG contrast independently of the arithmetic above —
 * a guarantee checked with the same luminance function that produced the
 * colours is not checked at all.
 */
export function accentRamp(primaryColor: string): { light: AccentRamp; dark: AccentRamp } {
	const brand = parseHex(primaryColor);
	const brandLuminance = luminance(brand);

	const light = withLuminance(brand, Math.min(brandLuminance, LIGHT_ACCENT_MAX_LUMINANCE));
	const lightLuminance = luminance(light);
	// Darker where there is room to darken, lighter where there is not: a
	// near-black accent has nothing left below it, which is why the portal's own
	// button was `bg-neutral-900 hover:bg-neutral-700` before this pass.
	const lightHover = withLuminance(
		light,
		lightLuminance >= 0.045 ? lightLuminance * 0.68 : lightLuminance + 0.03
	);

	const dark = withLuminance(
		brand,
		Math.min(Math.max(brandLuminance, DARK_ACCENT_MIN_LUMINANCE), DARK_ACCENT_MAX_LUMINANCE)
	);
	const darkHover = withLuminance(dark, luminance(dark) + 0.11);

	return {
		light: {
			accent: toHex(light),
			accentHover: toHex(lightHover),
			// A literal rather than `var(--ui-light-panel)`: what has to hold is
			// 4.5:1 against the derived accent, not equality with another token,
			// and the contrast test is what holds it.
			accentInk: '#ffffff',
			accentSurface: toHex(withLuminance(light, LIGHT_ACCENT_SURFACE_LUMINANCE))
		},
		dark: {
			accent: toHex(dark),
			accentHover: toHex(darkHover),
			accentInk: '#0e1116',
			accentSurface: toHex(withLuminance(dark, DARK_ACCENT_SURFACE_LUMINANCE))
		}
	};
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
		`}\n`
	);
}
