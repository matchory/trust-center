import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
	DEFAULT_ORGANIZATION_NAME,
	FONT_WEIGHTS,
	HOME_LEAD_MAX,
	HOME_TITLE_MAX,
	LOGO_CONTENT_TYPES
} from '../../content-types';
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

const perLocale = (max: number) => z.record(z.string(), z.string().min(1).max(max)).default({});

const schema = z.object({
	organizationName: z.string().min(1).max(120).default(DEFAULT_ORGANIZATION_NAME),
	primaryColor: hexColor.default('#1c6b80'),
	surfaceColor: hexColor.default('#ffffff'),
	inkColor: hexColor.default('#14181f'),
	// Null follows the accent.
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
	savedAt: z.string().datetime().nullable().default(null)
});

export type Branding = z.infer<typeof schema>;

/** A digest of the storage key, never the key itself: page data must not carry one. */
export function logoVersion(storageKey: string): string {
	return createHash('sha256').update(storageKey).digest('hex').slice(0, 12);
}

function logoUrl(path: string, storageKey: string | null): string | null {
	return storageKey === null ? null : `${path}?v=${logoVersion(storageKey)}`;
}

export function pageBranding(branding: Branding) {
	const { logoStorageKey, darkLogoStorageKey, fonts, ...rest } = branding;
	return {
		...rest,
		logoUrl: logoUrl('/api/branding/logo', logoStorageKey),
		darkLogoUrl: logoUrl('/api/branding/logo-dark', darkLogoStorageKey),
		fontWeights: FONT_WEIGHTS.filter((weight) => fonts[weight] !== undefined)
	};
}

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
	const value: Branding = { ...values, savedAt: new Date().toISOString() };

	await db
		.insert(setting)
		.values({ key: BRANDING_SETTING_KEY, value })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value, updatedAt: new Date() }
		});
}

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

/** Lifts by offset from grey, not by blending toward white, which would wash the hue out. */
export function withLuminance(rgb: Linear, target: number): Linear {
	const current = luminance(rgb);

	if (current > target) {
		const factor = target / current;
		return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
	}

	return onGrey(rgb, target, current > 0 ? target / current : 0);
}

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

// Both a link colour and a button background under white ink: 0.13 gives 6.0:1 against white.
const LIGHT_ACCENT_MAX_LUMINANCE = 0.13;
const LIGHT_ACCENT_SURFACE_LUMINANCE = 0.87;

// Half the brand's offset from grey: a blend toward white reads as a second grey at this luminance.
const LIGHT_ACCENT_SURFACE_CHROMA = 0.5;

// Bright enough for text on the dark panel (5.9:1), dark enough to carry near-black ink (10.8:1).
export const DARK_ACCENT_MIN_LUMINANCE = 0.3;
export const DARK_ACCENT_MAX_LUMINANCE = 0.55;
const DARK_ACCENT_SURFACE_LUMINANCE = 0.025;

export interface AccentRamp {
	accent: string;
	accentHover: string;
	accentInk: string;
	accentSurface: string;
}

export function accentRamp(primaryColor: string): { light: AccentRamp; dark: AccentRamp } {
	const brand = parseHex(primaryColor);
	const brandLuminance = luminance(brand);

	const light = withLuminance(brand, Math.min(brandLuminance, LIGHT_ACCENT_MAX_LUMINANCE));
	const lightLuminance = luminance(light);
	// A near-black accent has no room to darken.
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

export { brandingCss } from './theme';
