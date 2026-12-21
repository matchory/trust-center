import { getConfig } from '../config';
import { guardedGet, ResponseTooLarge, type PinnedResponse } from '../oauth/fetch-guard';
import { readFontMetadata, type FontMetadata } from './font-metadata';
import { FALLBACK_FAMILIES } from './google-fonts-fallback';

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
 *   without a user agent, it answers one complete TrueType file per weight
 *   (to a browser it answers WOFF2 split by script into many files), which is
 *   one file to store and serve per face;
 * - the files themselves, on `fonts.gstatic.com`, the only host a file is
 *   fetched from.
 */

/** A family the picker offers: its name, its category, and its upright weights the portal uses. */
export interface GoogleFamily {
	family: string;
	category: string;
	weights: number[];
}

export interface GoogleFontList {
	/** False under `GOOGLE_FONTS_ENABLED=false`: no families, and no request was made. */
	enabled: boolean;
	families: GoogleFamily[];
	/** False when this server could not fetch the live list, and `families` is the bundled one. */
	live: boolean;
}

const DISABLED: GoogleFontList = { enabled: false, families: [], live: false };

/** The weights the portal sets text in: light and regular body text, and the headings. */
const PORTAL_WEIGHTS = [300, 400, 500, 600, 700];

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
const parseGoogleJson = (response: PinnedResponse): unknown =>
	JSON.parse(response.body.replace(/^\)\]\}'\s*/, ''));

/**
 * The families the picker offers: open-source families with an upright 400,
 * in Google's order of popularity. Never throws: when the live list cannot be
 * had, the bundled fifty most used families stand in, and `live` says so.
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
		const response = await guardedGet(new URL(LIST_URL), { limits: LIST_LIMITS });
		const families = familiesFrom(parseGoogleJson(response));
		if (families.length > 0) return { enabled: true, families, live: true };
	} catch {
		// Unreachable, refused, or a shape this code does not know: the bundled list.
	}
	return { enabled: true, families: FALLBACK_FAMILIES, live: false };
}

interface ListedFamily {
	family?: unknown;
	category?: unknown;
	fonts?: unknown;
	popularity?: unknown;
	isOpenSource?: unknown;
}

function familiesFrom(json: unknown): GoogleFamily[] {
	const listed = (json as { familyMetadataList?: unknown })?.familyMetadataList;
	if (!Array.isArray(listed)) return [];
	return (listed as ListedFamily[])
		.filter(
			(entry) =>
				typeof entry.family === 'string' &&
				entry.family.length <= 100 &&
				entry.isOpenSource !== false &&
				typeof entry.fonts === 'object' &&
				entry.fonts !== null &&
				'400' in entry.fonts
		)
		.sort((a, b) => Number(a.popularity ?? Infinity) - Number(b.popularity ?? Infinity))
		.map((entry) => ({
			family: entry.family as string,
			category: typeof entry.category === 'string' ? entry.category : '',
			weights: PORTAL_WEIGHTS.filter((weight) => String(weight) in (entry.fonts as object))
		}));
}

export type DownloadedFace = FontMetadata & { bytes: Uint8Array };

export type GoogleDownload =
	| { ok: true; family: string; licence: string; faces: DownloadedFace[] }
	| {
			ok: false;
			/**
			 * `unknown`: not a family the picker offers. `unavailable`: Google did
			 * not answer as expected. `too-large`: a file is past the limit.
			 * `unreadable`: a file is not a font whose weight can be read.
			 */
			reason: 'unknown' | 'unavailable' | 'too-large' | 'unreadable';
	  };

/**
 * Downloads a family's upright faces in the weights the portal uses, each
 * checked as an upload is (its type sniffed, its weight read from the file),
 * and its licence. Stores nothing: the caller stores what it keeps.
 */
export async function downloadGoogleFamily(
	family: string,
	maxFileBytes: number
): Promise<GoogleDownload> {
	const entry = (await googleFontList()).families.find((listed) => listed.family === family);
	if (!entry || entry.weights.length === 0) return { ok: false, reason: 'unknown' };

	try {
		const [licence, sources] = await Promise.all([
			familyLicence(family),
			faceSources(family, entry.weights)
		]);
		if (!licence || sources.length === 0) return { ok: false, reason: 'unavailable' };

		const faces = await Promise.all(
			sources.map(async (source) => {
				const response = await guardedGet(source, {
					limits: { maxBytes: maxFileBytes, timeoutMs: 15_000, accept: '*/*' }
				});
				const bytes = response.bytes ?? new Uint8Array();
				const metadata = readFontMetadata(bytes);
				return metadata ? { ...metadata, bytes } : null;
			})
		);
		if (faces.some((face) => face === null)) return { ok: false, reason: 'unreadable' };
		return { ok: true, family, licence, faces: faces as DownloadedFace[] };
	} catch (cause) {
		if (cause instanceof Error && cause.cause instanceof ResponseTooLarge) {
			return { ok: false, reason: 'too-large' };
		}
		return { ok: false, reason: 'unavailable' };
	}
}

/** Google's licence code (`ofl`, `apache2`, `ufl`), or null when it names none. */
async function familyLicence(family: string): Promise<string | null> {
	const response = await guardedGet(new URL(FAMILY_URL + encodeURIComponent(family)), {
		limits: SMALL_LIMITS
	});
	const licence = (parseGoogleJson(response) as { license?: unknown })?.license;
	return typeof licence === 'string' && /^[a-z0-9.-]{1,40}$/i.test(licence)
		? licence.toLowerCase()
		: null;
}

/**
 * The files' addresses, from the CSS API's answer: one upright face per
 * weight asked for. An address on any host but Google's file host is
 * ignored, so the CSS cannot send this server anywhere else.
 */
async function faceSources(family: string, weights: number[]): Promise<URL[]> {
	const url = new URL(CSS_URL);
	url.searchParams.set('family', `${family}:wght@${weights.join(';')}`);
	const response = await guardedGet(url, { limits: { ...SMALL_LIMITS, accept: 'text/css' } });

	const sources: URL[] = [];
	for (const [, block] of response.body.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
		const style = /font-style:\s*(\w+)/.exec(block!)?.[1];
		const weight = Number(/font-weight:\s*(\d+)/.exec(block!)?.[1]);
		const src = /src:\s*url\(([^)\s'"]+)\)/.exec(block!)?.[1];
		if (style !== 'normal' || !weights.includes(weight) || !src) continue;
		const address = URL.canParse(src) ? new URL(src) : null;
		if (address?.protocol === 'https:' && address.hostname === FILE_HOST) sources.push(address);
	}
	return sources;
}
