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
import { recordEvent, type StaffAct } from '../audit';
import { toLf } from '../http/read-form';
import type { Db } from '../db';
import { setting } from '../db/schema';

export const BRANDING_SETTING_KEY = 'branding';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const httpsUrl = z.string().url().startsWith('https://');

const logoContentType = z.enum(LOGO_CONTENT_TYPES);
const cssWeight = z.number().int().min(1).max(1000);
const fontFace = z.object({
	storageKey: z.string(),
	contentType: z.string(),
	sha256: z.string(),
	weight: z.object({ min: cssWeight, max: cssWeight }).refine((weight) => weight.min <= weight.max),
	style: z.enum(['normal', 'italic']),
	fileName: z.string().max(255).nullable().default(null)
});
export type FontFace = z.infer<typeof fontFace>;

const googleFont = z.object({
	family: z.string().min(1).max(100),
	licence: z.string().min(1).max(40)
});

const perLocale = (max: number) => z.record(z.string(), z.string().min(1).max(max)).default({});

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
	// Null follows the accent.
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

export function fontFaceUrl(face: FontFace): string {
	return `/api/branding/font/${fontFaceKey(face)}?v=${face.sha256.slice(0, 12)}`;
}

export function pageBranding(branding: Branding) {
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	const { logoStorageKey, darkLogoStorageKey, fontFaces, googleFont, ...rest } = branding;
	return {
		...rest,
		logoUrl: logoUrl('/api/branding/logo', logoStorageKey),
		darkLogoUrl: logoUrl('/api/branding/logo-dark', darkLogoStorageKey)
	};
}

/** For the settings page only: an uploaded file's name is not for the public pages' data. */
export function pageTypeface({ fontFaces, googleFont }: Branding) {
	return {
		googleFont,
		fontFaces: fontFaces.map((face) => ({
			key: fontFaceKey(face),
			weight: face.weight,
			style: face.style,
			fileName: face.fileName,
			url: fontFaceUrl(face)
		}))
	};
}

/** Records stored before `fontFaces` kept one upright file per weight, under `fonts`. */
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

export function parseBranding(value: unknown): Branding {
	return schema.parse(fromWeightRecord(value ?? {}));
}

export async function getBranding(db: Db): Promise<Branding> {
	return (await getVersionedBranding(db)).branding;
}

/** One read, so a save committed in between cannot pair the old values with the new version. */
export async function getVersionedBranding(
	db: Db
): Promise<{ branding: Branding; updatedAt: Date | null }> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, BRANDING_SETTING_KEY))
		.limit(1);

	return { branding: parseBranding(row?.value), updatedAt: row?.updatedAt ?? null };
}

/**
 * Leaves out colours equal to their default, or a release that changes a default would never
 * reach a deployment that did not choose one: the form posts every colour.
 */
export function brandingForStorage(branding: Branding): Partial<Branding> {
	const stored: Partial<Branding> = { ...branding };
	for (const key of Object.keys(DEFAULT_COLOURS) as (keyof typeof DEFAULT_COLOURS)[]) {
		if (branding[key].toLowerCase() === DEFAULT_COLOURS[key]) delete stored[key];
	}
	return stored;
}

export interface BrandingWrite {
	/** Null for no row yet. Left out, the write is unconditional: tests and fixtures only. */
	expectedUpdatedAt?: Date | null;
	/** Stamps `savedAt`, from which the security.txt expiry is derived. */
	renew?: boolean;
}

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

	// A JavaScript Date carries milliseconds, the column's own default microseconds.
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

// A text stored as CRLF comes back from the form as LF.
const comparable = (value: unknown) =>
	JSON.stringify(value, (_key, inner) => (typeof inner === 'string' ? toLf(inner) : inner));

/** Names only: `contactEmail` is personal data. A cleared field is missing from `after`. */
const changedFields = (after: Branding, before: Branding) =>
	([...new Set([...Object.keys(after), ...Object.keys(before)])] as (keyof Branding)[]).filter(
		(key) => key !== 'savedAt' && comparable(after[key]) !== comparable(before[key])
	);

/** Null when stale. A save that changes nothing still renews security.txt, but is no event. */
export async function saveBranding(
	db: Db,
	branding: Branding,
	previous: Branding,
	{ logoReplaced, ...version }: BrandingWrite & { logoReplaced?: boolean },
	by: StaffAct
): Promise<Date | null> {
	return db.transaction(async (tx) => {
		const updatedAt = await setBranding(tx, branding, version);
		const changed = changedFields(branding, previous);
		if (updatedAt && (changed.length > 0 || logoReplaced)) {
			await recordEvent(tx, {
				action: 'settings.branding.updated',
				actor: { type: 'staff', id: by.staffId },
				subjectType: 'setting',
				subjectId: 'branding',
				ip: by.ip,
				ua: by.ua,
				meta: { changed, logoReplaced }
			});
		}
		return updatedAt;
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
