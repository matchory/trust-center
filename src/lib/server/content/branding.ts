import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	DEFAULT_ORGANIZATION_NAME,
	FONT_WEIGHTS,
	HOME_LEAD_MAX,
	HOME_TITLE_MAX,
	LOGO_CONTENT_TYPES
} from '../../content-types';
import { fontFaceKey, MAX_FONT_FACES } from '../../font-faces';
import type { Db } from '../db';
import { setting } from '../db/schema';

export const BRANDING_SETTING_KEY = 'branding';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const httpsUrl = z.string().url().startsWith('https://');

const logoContentType = z.enum(LOGO_CONTENT_TYPES);
const cssWeight = z.number().int().min(1).max(1000);
/**
 * One stored font file, by what the file says it is: its weight (a range, for
 * a variable font) and style are read from the file, never chosen by hand.
 */
const fontFace = z.object({
	storageKey: z.string(),
	contentType: z.string(),
	sha256: z.string(),
	weight: z.object({ min: cssWeight, max: cssWeight }).refine((weight) => weight.min <= weight.max),
	style: z.enum(['normal', 'italic']),
	// The name it was uploaded under, shown beside the face; null for a face
	// stored before names were kept, and for a downloaded one.
	fileName: z.string().max(255).nullable().default(null)
});
export type FontFace = z.infer<typeof fontFace>;

/**
 * Where the typeface came from, when it is a Google Fonts family: its name
 * and the licence Google publishes it under, which is what the settings page
 * tells the operator. Null for files the operator uploaded, whose licence is
 * theirs to hold.
 */
const googleFont = z.object({
	family: z.string().min(1).max(100),
	licence: z.string().min(1).max(40)
});

/* Keyed by locale. A locale with no entry shows the product's own string in
   that locale, never another locale's text: a title is one line, and the
   portal's fallback notice is for content, not for a heading. */
const perLocale = (max: number) => z.record(z.string(), z.string().min(1).max(max)).default({});

/**
 * What the portal renders when no operator has chosen a colour. The accent and
 * the ink are `app.css`'s own `--ui-light-accent` and `--ui-light-ink`; the
 * surface is white, the portal's light canvas since the theme first existed
 * (the console's own canvas is the slightly darker `--ui-light-canvas`, which
 * is not an operator colour). The settings page shows these in its pickers.
 */
export const DEFAULT_COLOURS = {
	primaryColor: '#1c6b80',
	surfaceColor: '#ffffff',
	inkColor: '#14181f'
} as const;

const schema = z.object({
	organizationName: z.string().min(1).max(120).default(DEFAULT_ORGANIZATION_NAME),
	primaryColor: hexColor.default(DEFAULT_COLOURS.primaryColor),
	surfaceColor: hexColor.default(DEFAULT_COLOURS.surfaceColor),
	inkColor: hexColor.default(DEFAULT_COLOURS.inkColor),
	// Null means "use the accent": the action colour is optional so a value
	// stored before it existed keeps rendering exactly as it did.
	actionColor: hexColor.nullable().default(null),
	cornerStyle: z.enum(['crisp', 'soft']).default('soft'),
	bodyWeight: z.enum(['light', 'regular']).default('regular'),
	fontFaces: z.array(fontFace).max(MAX_FONT_FACES).default([]),
	googleFont: googleFont.nullable().default(null),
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
	// Stamped by setBranding when a save of the settings page renews it; the
	// settings screen derives the security.txt expiry from it (a year on).
	savedAt: z.string().datetime().nullable().default(null)
});

export type Branding = z.infer<typeof schema>;

/**
 * A logo's version: a digest of its storage key, never the key itself, since
 * page data must not carry a storage key. A replaced logo is a new object and
 * so a new version, which is what lets the logo endpoints cache a versioned
 * request for good.
 */
export function logoVersion(storageKey: string): string {
	return createHash('sha256').update(storageKey).digest('hex').slice(0, 12);
}

/** A logo's versioned address, or null when there is none. */
function logoUrl(path: string, storageKey: string | null): string | null {
	return storageKey === null ? null : `${path}?v=${logoVersion(storageKey)}`;
}

/**
 * A font face's versioned address: the first twelve characters of the file's
 * hash, so a replaced file is a new address and the stylesheet that names it
 * can be cached for good.
 */
export function fontFaceUrl(face: FontFace): string {
	return `/api/branding/font/${fontFaceKey(face)}?v=${face.sha256.slice(0, 12)}`;
}

export function pageBranding(branding: Branding) {
	const { logoStorageKey, darkLogoStorageKey, fontFaces, ...rest } = branding;
	return {
		...rest,
		logoUrl: logoUrl('/api/branding/logo', logoStorageKey),
		darkLogoUrl: logoUrl('/api/branding/logo-dark', darkLogoStorageKey),
		fontFaces: fontFaces.map((face) => ({
			key: fontFaceKey(face),
			weight: face.weight,
			style: face.style,
			fileName: face.fileName,
			url: fontFaceUrl(face)
		}))
	};
}

/**
 * A record stored before faces were read from their files kept one file per
 * weight, under `fonts`, every one of them upright. Read as faces so it keeps
 * rendering, and written in the new shape at the next save.
 */
function fromWeightRecord(value: unknown): unknown {
	if (typeof value !== 'object' || value === null || !('fonts' in value)) return value;
	const { fonts, ...rest } = value as { fonts: unknown } & Record<string, unknown>;
	if ('fontFaces' in rest || typeof fonts !== 'object' || fonts === null) return rest;
	return {
		...rest,
		fontFaces: FONT_WEIGHTS.flatMap((weight) => {
			const file = (fonts as Record<string, object | undefined>)[weight];
			const at = Number(weight);
			return file ? [{ ...file, weight: { min: at, max: at }, style: 'normal' }] : [];
		})
	};
}

/** Throws on invalid input rather than silently defaulting: a stored value
 * that fails validation is a configuration error an operator must see. */
export function parseBranding(value: unknown): Branding {
	return schema.parse(fromWeightRecord(value ?? {}));
}

export async function getBranding(db: Db): Promise<Branding> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, BRANDING_SETTING_KEY))
		.limit(1);

	return parseBranding(row?.value);
}

/**
 * The record as stored: a colour equal to its default is left out, and
 * `parseBranding` fills it back in on read. The settings form always posts
 * every colour, so without this a save that touched only the organisation
 * name would record the product's defaults as if the operator had chosen
 * them, and a later release that changes a default would never reach that
 * deployment. Picking exactly the default is, by the same token, keeping it.
 */
export function brandingForStorage(branding: Branding): Partial<Branding> {
	const stored: Partial<Branding> = { ...branding };
	for (const key of Object.keys(DEFAULT_COLOURS) as (keyof typeof DEFAULT_COLOURS)[]) {
		if (branding[key].toLowerCase() === DEFAULT_COLOURS[key]) delete stored[key];
	}
	return stored;
}

export interface BrandingWrite {
	/**
	 * The row's `updated_at` as the writer read it, or null for "no row yet":
	 * the write lands only if it is still that, and otherwise answers null, so
	 * a second tab cannot overwrite a save it never saw (and point the portal
	 * at an object the first one discarded). Left out (`undefined`), the write
	 * is unconditional: fixtures and tests only, since every action of the
	 * settings page sends a version and refuses a submission without one.
	 */
	expectedUpdatedAt?: Date | null;
	/**
	 * Whether this write renews security.txt, by stamping `savedAt`. Only a
	 * save of the settings page does, which is what that page tells the
	 * operator; removing a logo keeps the stamp the record already has.
	 */
	renew?: boolean;
}

/**
 * Writes the setting, and answers the row's new `updated_at`, or null when
 * `expectedUpdatedAt` no longer matches. The caller never supplies a new
 * `savedAt`: a renewing write stamps it here, and any other keeps the stored
 * one, since a stamp a caller could set is a stamp that could lie.
 */
export async function setBranding(
	db: Db,
	values: Branding,
	{ expectedUpdatedAt, renew = true }: BrandingWrite = {}
): Promise<Date | null> {
	const updatedAt = new Date();
	const value = brandingForStorage(
		renew ? { ...values, savedAt: updatedAt.toISOString() } : values
	);

	if (expectedUpdatedAt === undefined) {
		await db
			.insert(setting)
			.values({ key: BRANDING_SETTING_KEY, value, updatedAt })
			.onConflictDoUpdate({ target: setting.key, set: { value, updatedAt } });
		return updatedAt;
	}

	if (expectedUpdatedAt === null) {
		const inserted = await db
			.insert(setting)
			.values({ key: BRANDING_SETTING_KEY, value, updatedAt })
			.onConflictDoNothing()
			.returning({ key: setting.key });
		return inserted.length > 0 ? updatedAt : null;
	}

	// To the millisecond: a JavaScript Date carries no more, and a row written
	// by the column's own default carries microseconds.
	const updated = await db
		.update(setting)
		.set({ value, updatedAt })
		.where(
			and(
				eq(setting.key, BRANDING_SETTING_KEY),
				sql`date_trunc('milliseconds', ${setting.updatedAt}) = ${expectedUpdatedAt.toISOString()}::timestamptz`
			)
		)
		.returning({ key: setting.key });
	return updated.length > 0 ? updatedAt : null;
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
