import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { coversRegular, MAX_FONT_BYTES, MAX_FONT_SOURCE_BYTES, overlaps } from '../../font-faces';
import { getConfig } from '../config';
import { guardedGet, ResponseTooLarge } from '../oauth/fetch-guard';
import { readFontMetadata, type FontMetadata } from './font-metadata';
import { FALLBACK_FAMILIES } from './google-fonts-fallback';
import { toWoff2 } from './woff2';

/*
 * Google Fonts, from this server only. The console's and the portal's CSP
 * name no third-party origin, so no browser here ever contacts Google: the
 * family list is fetched server-side, a chosen family's files are downloaded
 * server-side, and the portal serves them from `/api/branding/font/…` like an
 * uploaded file. Every request goes through `guardedGet`, which connects only
 * to an address it checked is public.
 *
 * The addresses are Google's public ones, none of which needs a key:
 * - the family list, `fonts.google.com/metadata/fonts`, the JSON the Google
 *   Fonts site itself reads (the Developer API's list needs a key);
 * - a family's own metadata, `fonts.google.com/metadata/fonts/{family}`, for
 *   its licence;
 * - the CSS API, `fonts.googleapis.com/css2`, for the files' addresses. Asked
 *   without a user agent, it answers one complete TrueType file per face (to
 *   a browser it answers WOFF2 split by script into many files), which is
 *   re-wrapped here as one WOFF2 file per face (`toWoff2`);
 * - the files themselves, on `fonts.gstatic.com`, the only host a file is
 *   fetched from.
 */

/** A family the picker offers: its name, its category, and the faces the portal uses that it has. */
export interface GoogleFamily {
	family: string;
	category: string;
	/** Upright weights among 300 to 700. */
	weights: number[];
	/** Italic weights among 400 and 700: body text and its bold. */
	italics: number[];
}

export interface GoogleFontList {
	/** False under `GOOGLE_FONTS_ENABLED=false`: no families, and no request was made. */
	enabled: boolean;
	families: GoogleFamily[];
	/** False when this server could not have the live list, and `families` is the bundled one. */
	live: boolean;
}

const DISABLED: GoogleFontList = { enabled: false, families: [], live: false };

/** The weights the portal sets text in: light and regular body text, and the headings. */
const PORTAL_WEIGHTS = [300, 400, 500, 600, 700];
const PORTAL_ITALICS = [400, 700];

/*
 * Families whose files cannot be stored: Chinese, Japanese and Korean faces
 * cover tens of thousands of characters and run to several megabytes per
 * weight, and so does any family whose own file Google lists past the
 * download limit. They are left out of the picker rather than offered and
 * refused.
 */
const CJK_SCRIPTS = new Set(['Hani', 'Hans', 'Hant', 'Jpan', 'Kore']);

const LIST_URL = 'https://fonts.google.com/metadata/fonts';
const FAMILY_URL = 'https://fonts.google.com/metadata/fonts/';
const CSS_URL = 'https://fonts.googleapis.com/css2';
const FILE_HOST = 'fonts.gstatic.com';

/* The list is about 3 MB of JSON. A day is how long Google's own CSS API asks
   its answers to be kept, and a failure is retried after ten minutes, so a
   deployment that cannot reach Google does not wait on it at every page load. */
const LIST_TTL_MS = 24 * 60 * 60_000;
const FAILED_LIST_TTL_MS = 10 * 60_000;
const LIST_LIMITS = { maxBytes: 8 * 1024 * 1024, timeoutMs: 8000 };
const SMALL_LIMITS = { maxBytes: 256 * 1024, timeoutMs: 5000 };

let cached: { list: GoogleFontList; expires: number } | null = null;
let pending: Promise<GoogleFontList> | null = null;

/** For the tests, which switch Google between reachable and not. */
export function forgetGoogleFontList(): void {
	cached = null;
	pending = null;
}

/**
 * Google's metadata answers start with `)]}'`, a guard against reading it as
 * a script; the list does not today, a family's metadata does.
 */
const parseGoogleJson = (body: string): unknown => JSON.parse(body.replace(/^\)\]\}'\s*/, ''));

/**
 * The families the picker offers: open-source families with an upright 400
 * whose files can be stored, in Google's order of popularity. Never throws:
 * when the live list cannot be had, the bundled most used families stand in,
 * and `live` says so.
 */
export function googleFontList(now = Date.now()): Promise<GoogleFontList> {
	if (!getConfig().googleFonts.enabled) return Promise.resolve(DISABLED);
	if (cached && cached.expires > now) return Promise.resolve(cached.list);
	// One fetch for every page that asks while it runs.
	pending ??= fetchList().then((list) => {
		cached = { list, expires: now + (list.live ? LIST_TTL_MS : FAILED_LIST_TTL_MS) };
		pending = null;
		return list;
	});
	return pending;
}

async function fetchList(): Promise<GoogleFontList> {
	try {
		// The e2e servers' stand-in for Google: the list read from a file, so the
		// picker can be driven in a browser with no test reaching the network.
		// Not configuration: a path set on a deployment by mistake or by somebody
		// else would be read from its disk, so it counts only beside the flag that
		// says this server is one of the e2e suite's.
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

/** One entry of the list, as much of it as is read; anything else about it is ignored. */
const listedFamily = z.object({
	family: z.string().min(1).max(100),
	category: z.string().max(40).catch(''),
	fonts: z.record(z.string(), z.unknown()),
	popularity: z.number().catch(Number.MAX_SAFE_INTEGER),
	isOpenSource: z.boolean().catch(true),
	primaryScript: z.string().catch(''),
	size: z.number().catch(0)
});

/** The picker's families from the list's JSON; an entry that does not parse is left out. */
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

export type DownloadedFace = FontMetadata & { bytes: Uint8Array };

export type GoogleDownload =
	| { ok: true; family: string; licence: string; faces: DownloadedFace[] }
	| {
			ok: false;
			/**
			 * `unknown`: not a family the picker offers. `unavailable`: Google did
			 * not answer as expected, or with faces that do not make a typeface.
			 * `too-large`: a file is past the limit, before or after compression.
			 * `unreadable`: a file is not a font whose weight can be read.
			 */
			reason: 'unknown' | 'unavailable' | 'too-large' | 'unreadable';
	  };

/**
 * Downloads a family's faces in the weights the portal uses, upright and
 * italic, each checked as an upload is (its weight and style read from the
 * file, then re-wrapped as WOFF2 within the size limit), and its licence. The
 * faces must make a typeface as uploads must: none overlapping, and one
 * upright face covering 400. Stores nothing: the caller stores what it keeps.
 */
export async function downloadGoogleFamily(family: string): Promise<GoogleDownload> {
	const entry = (await googleFontList()).families.find((listed) => listed.family === family);
	if (!entry || entry.weights.length === 0) return { ok: false, reason: 'unknown' };

	try {
		const [licence, sources] = await Promise.all([familyLicence(family), faceSources(entry)]);
		if (!licence || sources.length === 0) return { ok: false, reason: 'unavailable' };

		const faces: DownloadedFace[] = [];
		for (const file of await Promise.all(sources.map(downloadFace))) {
			if (file === 'unreadable' || file === 'too-large') return { ok: false, reason: file };
			if (faces.some((face) => overlaps(face, file))) return { ok: false, reason: 'unavailable' };
			faces.push(file);
		}
		if (!faces.some(coversRegular)) return { ok: false, reason: 'unavailable' };
		// The CSS lists italics first; the page lists upright first, lightest first.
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

async function downloadFace(source: URL): Promise<DownloadedFace | 'unreadable' | 'too-large'> {
	const response = await guardedGet(source, {
		limits: { maxBytes: MAX_FONT_SOURCE_BYTES, timeoutMs: 15_000, accept: '*/*' }
	});
	const bytes = response.bytes ?? new Uint8Array();
	const metadata = readFontMetadata(bytes);
	const woff2 = metadata && (await toWoff2(bytes));
	if (!metadata || !woff2) return 'unreadable';
	if (woff2.length > MAX_FONT_BYTES) return 'too-large';
	return { ...metadata, contentType: 'font/woff2', bytes: woff2 };
}

/** Google's licence code (`ofl`, `apache2`, `ufl`), or null when it names none. */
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
 * The files' addresses, from the CSS API's answer: one face per weight and
 * style asked for. An address on any host but Google's file host is ignored,
 * so the CSS cannot send this server anywhere else.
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
