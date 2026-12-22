import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { coversRegular, MAX_FONT_SOURCE_BYTES, overlaps } from '../../font-faces';
import { getConfig } from '../config';
import { guardedGet, ResponseTooLarge } from '../oauth/fetch-guard';
import { FALLBACK_FAMILIES } from './google-fonts-fallback';
import { servedFace, type ServedFace } from './woff2';

/* Only this server contacts Google: the CSP names no third-party origin. */

export interface GoogleFamily {
	family: string;
	category: string;
	weights: number[];
	italics: number[];
}

export interface GoogleFontList {
	enabled: boolean;
	families: GoogleFamily[];
	live: boolean;
}

const DISABLED: GoogleFontList = { enabled: false, families: [], live: false };

const PORTAL_WEIGHTS = [300, 400, 500, 600, 700];
const PORTAL_ITALICS = [400, 700];

/* Left out of the picker: their files run past the download limit. */
const CJK_SCRIPTS = new Set(['Hani', 'Hans', 'Hant', 'Jpan', 'Kore']);

const LIST_URL = 'https://fonts.google.com/metadata/fonts';
const FAMILY_URL = 'https://fonts.google.com/metadata/fonts/';
const CSS_URL = 'https://fonts.googleapis.com/css2';
const FILE_HOST = 'fonts.gstatic.com';

const LIST_TTL_MS = 24 * 60 * 60_000;
const FAILED_LIST_TTL_MS = 10 * 60_000;
const LIST_LIMITS = { maxBytes: 8 * 1024 * 1024, timeoutMs: 8000 };
const SMALL_LIMITS = { maxBytes: 256 * 1024, timeoutMs: 5000 };

let cached: { list: GoogleFontList; expires: number } | null = null;
let pending: Promise<GoogleFontList> | null = null;

export function forgetGoogleFontList(): void {
	cached = null;
	pending = null;
}

/** Google prefixes some answers with `)]}'`, so they cannot be read as a script. */
const parseGoogleJson = (body: string): unknown => JSON.parse(body.replace(/^\)\]\}'\s*/, ''));

export function googleFontList(now = Date.now()): Promise<GoogleFontList> {
	if (!getConfig().googleFonts.enabled) return Promise.resolve(DISABLED);
	if (cached && cached.expires > now) return Promise.resolve(cached.list);
	pending ??= fetchList().then((list) => {
		cached = { list, expires: now + (list.live ? LIST_TTL_MS : FAILED_LIST_TTL_MS) };
		pending = null;
		return list;
	});
	return pending;
}

async function fetchList(): Promise<GoogleFontList> {
	try {
		// Only beside the e2e flag: a path set on a deployment would be read from its disk.
		const fixture =
			process.env.E2E_FIXTURES === 'true' ? process.env.GOOGLE_FONTS_LIST_FIXTURE : undefined;
		const body = fixture
			? await readFile(fixture, 'utf8')
			: (await guardedGet(new URL(LIST_URL), { limits: LIST_LIMITS })).body;
		const families = familiesFrom(parseGoogleJson(body));
		if (families.length > 0) return { enabled: true, families, live: true };
	} catch {
		// Unreachable, refused, or a shape this code does not know: the bundled list.
	}
	return { enabled: true, families: FALLBACK_FAMILIES, live: false };
}

const listedFamily = z.object({
	family: z.string().min(1).max(100),
	category: z.string().max(40).catch(''),
	fonts: z.record(z.string(), z.unknown()),
	popularity: z.number().catch(Number.MAX_SAFE_INTEGER),
	isOpenSource: z.boolean().catch(true),
	primaryScript: z.string().catch(''),
	size: z.number().catch(0)
});

export function familiesFrom(json: unknown): GoogleFamily[] {
	const listed = (json as { familyMetadataList?: unknown })?.familyMetadataList;
	if (!Array.isArray(listed)) return [];
	return listed
		.flatMap((entry) => {
			const parsed = listedFamily.safeParse(entry);
			return parsed.success ? [parsed.data] : [];
		})
		.filter(
			(entry) =>
				entry.isOpenSource &&
				'400' in entry.fonts &&
				!CJK_SCRIPTS.has(entry.primaryScript) &&
				entry.size <= MAX_FONT_SOURCE_BYTES
		)
		.sort((a, b) => a.popularity - b.popularity)
		.map((entry) => ({
			family: entry.family,
			category: entry.category,
			weights: PORTAL_WEIGHTS.filter((weight) => `${weight}` in entry.fonts),
			italics: PORTAL_ITALICS.filter((weight) => `${weight}i` in entry.fonts)
		}));
}

export type GoogleDownload =
	| { ok: true; family: string; licence: string; faces: ServedFace[] }
	| {
			ok: false;
			reason: 'unknown' | 'unavailable' | 'too-large' | 'unreadable';
	  };

export async function downloadGoogleFamily(family: string): Promise<GoogleDownload> {
	const entry = (await googleFontList()).families.find((listed) => listed.family === family);
	if (!entry || entry.weights.length === 0) return { ok: false, reason: 'unknown' };

	try {
		const [licence, sources] = await Promise.all([familyLicence(family), faceSources(entry)]);
		if (!licence || sources.length === 0) return { ok: false, reason: 'unavailable' };

		const faces: ServedFace[] = [];
		for (const file of await Promise.all(sources.map(downloadFace))) {
			if (file === 'unreadable' || file === 'too-large') return { ok: false, reason: file };
			if (faces.some((face) => overlaps(face, file))) return { ok: false, reason: 'unavailable' };
			faces.push(file);
		}
		if (!faces.some(coversRegular)) return { ok: false, reason: 'unavailable' };
		faces.sort(
			(a, b) =>
				(a.style === b.style ? 0 : a.style === 'normal' ? -1 : 1) || a.weight.min - b.weight.min
		);
		return { ok: true, family, licence, faces };
	} catch (cause) {
		if (cause instanceof Error && cause.cause instanceof ResponseTooLarge) {
			return { ok: false, reason: 'too-large' };
		}
		return { ok: false, reason: 'unavailable' };
	}
}

async function downloadFace(source: URL): Promise<ServedFace | 'unreadable' | 'too-large'> {
	const response = await guardedGet(source, {
		limits: { maxBytes: MAX_FONT_SOURCE_BYTES, timeoutMs: 15_000, accept: '*/*' }
	});
	return servedFace(response.bytes ?? new Uint8Array());
}

async function familyLicence(family: string): Promise<string | null> {
	const response = await guardedGet(new URL(FAMILY_URL + encodeURIComponent(family)), {
		limits: SMALL_LIMITS
	});
	const licence = (parseGoogleJson(response.body) as { license?: unknown })?.license;
	return typeof licence === 'string' && /^[a-z0-9.-]{1,40}$/i.test(licence)
		? licence.toLowerCase()
		: null;
}

/**
 * Any host but Google's file host is ignored, so the CSS cannot send this server elsewhere.
 * Asked without a user agent, the API answers one complete TrueType file per face.
 */
async function faceSources(entry: GoogleFamily): Promise<URL[]> {
	const url = new URL(CSS_URL);
	// The CSS API wants its tuples sorted, upright before italic.
	url.searchParams.set(
		'family',
		entry.italics.length > 0
			? `${entry.family}:ital,wght@${[
					...entry.weights.map((weight) => `0,${weight}`),
					...entry.italics.map((weight) => `1,${weight}`)
				].join(';')}`
			: `${entry.family}:wght@${entry.weights.join(';')}`
	);
	const response = await guardedGet(url, { limits: { ...SMALL_LIMITS, accept: 'text/css' } });

	const sources: URL[] = [];
	for (const [, block] of response.body.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
		const style = /font-style:\s*(\w+)/.exec(block!)?.[1];
		const weight = Number(/font-weight:\s*(\d+)/.exec(block!)?.[1]);
		const src = /src:\s*url\(([^)\s'"]+)\)/.exec(block!)?.[1];
		const wanted =
			style === 'normal'
				? entry.weights.includes(weight)
				: style === 'italic' && entry.italics.includes(weight);
		if (!wanted || !src) continue;
		const address = URL.canParse(src) ? new URL(src) : null;
		if (address?.protocol === 'https:' && address.hostname === FILE_HOST) sources.push(address);
	}
	return sources;
}
