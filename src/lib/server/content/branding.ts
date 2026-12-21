import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
	DEFAULT_ORGANIZATION_NAME,
	FONT_WEIGHTS,
	HOME_LEAD_MAX,
	HOME_TITLE_MAX,
	LOGO_CONTENT_TYPES
} from '../../content-types';
import { recordEvent, type StaffAct } from '../audit';
import type { Db } from '../db';
import { setting } from '../db/schema';

export const BRANDING_SETTING_KEY = 'branding';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const httpsUrl = z.string().url().startsWith('https://');

const logoContentType = z.enum(LOGO_CONTENT_TYPES);
const fontFile = z.object({
	storageKey: z.string(),
	contentType: z.string(),
	sha256: z.string()
});

/* Keyed by locale. A locale with no entry shows the product's own string in
   that locale, never another locale's text: a title is one line, and the
   portal's fallback notice is for content, not for a heading. */
const perLocale = (max: number) => z.record(z.string(), z.string().min(1).max(max)).default({});

const schema = z.object({
	organizationName: z.string().min(1).max(120).default(DEFAULT_ORGANIZATION_NAME),
	primaryColor: hexColor.default('#1c6b80'),
	surfaceColor: hexColor.default('#ffffff'),
	inkColor: hexColor.default('#14181f'),
	// Null means "use the accent": the action colour is optional so a value
	// stored before it existed keeps rendering exactly as it did.
	actionColor: hexColor.nullable().default(null),
	cornerStyle: z.enum(['crisp', 'soft']).default('soft'),
	bodyWeight: z.enum(['light', 'regular']).default('regular'),
	fonts: z.partialRecord(z.enum(FONT_WEIGHTS), fontFile).default({}),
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
	homeTitle: perLocale(HOME_TITLE_MAX),
	homeLead: perLocale(HOME_LEAD_MAX),
	// Stamped by setBranding on every save; the settings screen derives the
	// security.txt expiry from it (a year on).
	savedAt: z.string().datetime().nullable().default(null)
});

export type Branding = z.infer<typeof schema>;

export function pageBranding(branding: Branding) {
	const { logoStorageKey, darkLogoStorageKey, fonts, ...rest } = branding;
	return {
		...rest,
		hasLogo: logoStorageKey !== null,
		hasDarkLogo: darkLogoStorageKey !== null,
		fontWeights: FONT_WEIGHTS.filter((weight) => fonts[weight] !== undefined)
	};
}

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

/** Callers do not supply `savedAt`: a stamp the caller could set is a stamp that could lie. */
export async function setBranding(db: Db, values: Branding): Promise<void> {
	const value: Branding = { ...values, savedAt: new Date().toISOString() };

	await db
		.insert(setting)
		.values({ key: BRANDING_SETTING_KEY, value })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value, updatedAt: new Date() }
		});
}

/**
 * The settings page's save: the new branding and its event, in one transaction.
 * The event names the fields that moved, never their values: `contactEmail` is
 * personal data, and an audit row can never be corrected once written.
 * `savedAt` moves on every save and is not a change an operator made.
 */
export async function saveBranding(
	db: Db,
	input: {
		branding: Branding;
		previous: Branding;
		logoReplaced: boolean;
	},
	by: StaffAct
): Promise<void> {
	const changed = (Object.keys(input.branding) as (keyof Branding)[]).filter(
		(key) =>
			key !== 'savedAt' &&
			JSON.stringify(input.branding[key]) !== JSON.stringify(input.previous[key])
	);

	await db.transaction(async (tx) => {
		await setBranding(tx, input.branding);
		await recordEvent(tx, {
			action: 'settings.branding.updated',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'setting',
			subjectId: 'branding',
			ip: by.ip,
			ua: by.ua,
			meta: { changed, logoReplaced: input.logoReplaced }
		});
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
 * Downward it is a multiply, which holds hue and saturation exactly. Upward a
 * plain multiply would leave the gamut, so the colour is split into a grey of
 * its own luminance and its offset from that grey, and set on a grey of the
 * target luminance with the offset scaled by the same factor the multiply would
 * use. The offset has zero luminance by construction, so the result lands on
 * the target exactly; where a channel would pass 0 or 1 the scale is shrunk to
 * the gamut's edge, which keeps the hue and gives up only the saturation that
 * a lighter colour has no room for.
 *
 * Not a blend toward white: every such blend lies on the colour-to-white line
 * and greys what it lifts, so the dark-mode accent of the default `#1c6b80`
 * would be `#7f99a5`, a blue-grey on every link, the action button and the
 * panel's top rule, where this gives `#2fa1c0`. A near-black brand has no
 * offset, so its lifted colour is grey — the honest answer for a colour with
 * no hue.
 *
 * Neither branch can divide by zero: the multiply runs only when
 * `current > target ≥ 0`, and the lift guards `current = 0` itself.
 */
export function withLuminance(rgb: Linear, target: number): Linear {
	const current = luminance(rgb);

	if (current > target) {
		const factor = target / current;
		return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
	}

	return onGrey(rgb, target, current > 0 ? target / current : 0);
}

/**
 * A grey of luminance `target` plus `rgb`'s offset from its own grey, scaled by
 * at most `maxScale` and less where a channel would leave 0…1.
 */
function onGrey(rgb: Linear, target: number, maxScale: number): Linear {
	const grey = luminance(rgb);
	const offset = rgb.map((channel) => channel - grey) as Linear;
	const scale = offset.reduce(
		(limit, d) =>
			d > 0 ? Math.min(limit, (1 - target) / d) : d < 0 ? Math.min(limit, target / -d) : limit,
		maxScale
	);

	return [target + scale * offset[0], target + scale * offset[1], target + scale * offset[2]];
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

/* The light surface is the tinted band and the selected card, so it has to
   read as the brand's colour and not as a second grey. Blending toward white
   cannot give that: every blend of a colour with white lies on one line in
   linear light, so at 0.87 its chroma is fixed at (1 − 0.87)/(1 − L) of the
   brand's — about a sixth — whichever colour the blend starts from, and the
   default teal came out `#eef0f1`. Instead the surface starts from the brand
   colour itself (the darkened accent has less chroma still), takes half of its
   offset from grey and sets that on a grey of exactly the target luminance.
   The offset has zero luminance by construction, so the surface lands on
   0.87 exactly and accent text keeps its ≈5.1:1 on it; the half is shrunk only
   where a channel would leave the gamut. */
const LIGHT_ACCENT_SURFACE_CHROMA = 0.5;

/* Dark mode inverts the problem: a near-black accent is invisible on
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
			accentSurface: toHex(
				onGrey(brand, LIGHT_ACCENT_SURFACE_LUMINANCE, LIGHT_ACCENT_SURFACE_CHROMA)
			)
		},
		dark: {
			accent: toHex(dark),
			accentHover: toHex(darkHover),
			accentInk: '#0e1116',
			accentSurface: toHex(withLuminance(dark, DARK_ACCENT_SURFACE_LUMINANCE))
		}
	};
}

// Lives beside the action ramp it emits; re-exported so importers keep one entry point.
export { brandingCss } from './theme';
