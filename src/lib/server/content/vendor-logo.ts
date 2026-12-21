import type { VendorLogoContentType } from '../../content-types';
import { sameSite } from '../domain';
import { guardedFetch, type GuardedFetchOptions, type PinnedResponse } from '../oauth/fetch-guard';
import { sniffLogoType } from './theme';

/*
 * A subprocessor's logo, looked for on the vendor's own website (spec
 * "Subprocessor logos"). The console names a domain, never a URL, and this
 * server asks only that site, only for its own icons:
 *
 * - its home page, for the icons its head declares (`rel="icon"` and
 *   `apple-touch-icon`), then `/favicon.ico`;
 * - every request through `guardedFetch`, which connects only to an address
 *   it checked is public, and only over HTTPS on the default port;
 * - a redirect only to the same site (`sameSite`), a few hops at most, each
 *   hop checked again; an icon declared on another site is not asked for;
 * - an answer only of the five image types, under a small cap, with its type
 *   read from the bytes; and the whole search under one short deadline.
 *
 * So the worst a person can make this server do is fetch a few small images
 * from a public site they named, which is what the feature is.
 */

/** The home page is read only for its head, so its first part is all that is kept. */
const PAGE_MAX_BYTES = 256 * 1024;
/** An icon worth showing at a few dozen pixels is far smaller than this. */
export const FETCHED_LOGO_MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
/** Declared icons asked for before `/favicon.ico`. */
const MAX_DECLARED = 3;
export const FETCH_DEADLINE_MS = 8000;
/** Lookups per person: enough to fill in a list of vendors, far too few to use this server as a fetcher. */
export const LOGO_FETCH_LIMIT = 30;
export const LOGO_FETCH_WINDOW_SECONDS = 10 * 60;

const ACCEPTED: Record<string, VendorLogoContentType> = {
	'image/png': 'image/png',
	'image/svg+xml': 'image/svg+xml',
	'image/webp': 'image/webp',
	'image/jpeg': 'image/jpeg',
	'image/x-icon': 'image/x-icon',
	// The type IANA registered for .ico; servers send either.
	'image/vnd.microsoft.icon': 'image/x-icon'
};

/**
 * The type of a vendor logo, by its bytes: what `sniffLogoType` reads for a
 * branding logo, plus an ICO file (a reserved zero, type 1, at least one
 * image) and a JPEG (its start-of-image marker). Served verbatim under
 * `nosniff`, so it must never be what the file claims about itself.
 */
export function sniffVendorLogoType(bytes: Uint8Array): VendorLogoContentType | null {
	const known = sniffLogoType(bytes);
	if (known) return known;
	if (
		bytes.length >= 6 &&
		bytes[0] === 0 &&
		bytes[1] === 0 &&
		bytes[2] === 1 &&
		bytes[3] === 0 &&
		(bytes[4]! > 0 || bytes[5]! > 0)
	) {
		return 'image/x-icon';
	}
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return 'image/jpeg';
	}
	return null;
}

export interface FetchedLogo {
	bytes: Uint8Array;
	contentType: VendorLogoContentType;
}

/** The two seams of `guardedFetch`, so a test answers every request itself. */
export type LogoFetchOptions = Pick<GuardedFetchOptions, 'fetchDocument' | 'resolveHost'> & {
	deadlineMs?: number;
	now?: () => number;
};

interface Icon {
	url: URL;
	/** The larger side it declares; an SVG or `any` counts as largest. */
	size: number;
}

const ATTRIBUTE = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

/** `&amp;` and its siblings, as an `href` in HTML may spell them. */
function unescapeHtml(value: string): string {
	return value
		.replace(/&amp;/gi, '&')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>');
}

/**
 * The icons a page's head declares, largest first, on the site of `domain`.
 * A scan of the `<link>` tags rather than a parser: the head is all that is
 * read, and what a tag fails to say only costs a candidate, never safety,
 * since each URL is checked like any other request.
 */
export function declaredIcons(html: string, page: URL, domain: string): URL[] {
	const head = html.split(/<\/head\s*>/i, 1)[0]!;
	const icons: Icon[] = [];
	for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
		const attributes = new Map<string, string>();
		for (const match of tag.matchAll(ATTRIBUTE)) {
			attributes.set(match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
		}
		const rel = (attributes.get('rel') ?? '').toLowerCase().split(/\s+/);
		const touch = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
		if (!touch && !rel.includes('icon')) continue;

		const type = attributes.get('type')?.toLowerCase();
		if (type && !ACCEPTED[type]) continue;

		const href = attributes.get('href');
		if (!href) continue;
		let url: URL;
		try {
			url = new URL(unescapeHtml(href.trim()), page);
		} catch {
			continue;
		}
		if (!allowed(url, domain)) continue;

		const sizes = (attributes.get('sizes') ?? '').toLowerCase();
		const svg = type === 'image/svg+xml' || url.pathname.toLowerCase().endsWith('.svg');
		const declared = Math.max(
			0,
			...[...sizes.matchAll(/(\d+)x(\d+)/g)].map((size) => Math.max(+size[1]!, +size[2]!))
		);
		// An apple-touch-icon without sizes is 180 pixels by Apple's definition;
		// a plain icon without them is usually the 16 or 32 pixel favicon.
		const size = svg || sizes === 'any' ? Infinity : declared || (touch ? 180 : 32);
		icons.push({ url, size });
	}
	const seen = new Set<string>();
	return icons
		.sort((a, b) => b.size - a.size)
		.map((icon) => icon.url)
		.filter((url) => !seen.has(url.href) && !!seen.add(url.href));
}

/** HTTPS on the default port, no credentials, on the site of `domain`. */
function allowed(url: URL, domain: string): boolean {
	return (
		url.protocol === 'https:' &&
		url.port === '' &&
		url.username === '' &&
		url.password === '' &&
		sameSite(url.hostname, domain)
	);
}

/**
 * The logo of the site at `domain` (already a hostname, `parseDomain`), or
 * null when none could be had: nothing declared or at `/favicon.ico`, an
 * answer of another type, too large, unreadable, or past the deadline. The
 * reason is not told apart: the console says "no logo found" either way, and
 * the person can upload one.
 */
export async function fetchVendorLogo(
	domain: string,
	opts: LogoFetchOptions = {}
): Promise<FetchedLogo | null> {
	// Each request is bounded by the time left, but a host's lookup has a
	// timeout of its own; the answer is never later than the deadline all the
	// same, and a request still out then ends at its own bound.
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), opts.deadlineMs ?? FETCH_DEADLINE_MS);
	});
	try {
		return await Promise.race([search(domain, opts), late]);
	} finally {
		clearTimeout(timer);
	}
}

async function search(domain: string, opts: LogoFetchOptions): Promise<FetchedLogo | null> {
	const now = opts.now ?? Date.now;
	const deadline = now() + (opts.deadlineMs ?? FETCH_DEADLINE_MS);

	/** GETs `url`, following a redirect only to the same site; null on any failure. */
	const follow = async (
		start: URL,
		limits: { accept: string; maxBytes: number; partial?: boolean }
	): Promise<{ url: URL; response: PinnedResponse } | null> => {
		let url = start;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
			const timeoutMs = deadline - now();
			if (timeoutMs <= 0 || !allowed(url, domain)) return null;
			let response: PinnedResponse;
			try {
				response = await guardedFetch(url, {
					fetchDocument: opts.fetchDocument,
					resolveHost: opts.resolveHost,
					limits: { ...limits, timeoutMs }
				});
			} catch {
				return null;
			}
			if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
				try {
					url = new URL(response.location, url);
				} catch {
					return null;
				}
				continue;
			}
			return response.status === 200 ? { url, response } : null;
		}
		return null;
	};

	const home = new URL(`https://${domain}/`);
	const page = await follow(home, {
		accept: 'text/html',
		maxBytes: PAGE_MAX_BYTES,
		partial: true
	});
	const declared = page
		? declaredIcons(page.response.body, page.url, domain).slice(0, MAX_DECLARED)
		: [];
	// The favicon of the site the home page settled on, then of the domain itself.
	const candidates = [
		...declared,
		...(page ? [new URL('/favicon.ico', page.url)] : []),
		new URL('/favicon.ico', home)
	].filter((url, index, all) => all.findIndex((other) => other.href === url.href) === index);

	for (const candidate of candidates) {
		const icon = await follow(candidate, {
			accept: Object.keys(ACCEPTED).join(', '),
			maxBytes: FETCHED_LOGO_MAX_BYTES
		});
		if (!icon) continue;
		const declaredType = icon.response.contentType?.split(';', 1)[0]!.trim().toLowerCase();
		if (!declaredType || !ACCEPTED[declaredType]) continue;
		const bytes = icon.response.bytes;
		if (!bytes || bytes.length === 0) continue;
		const contentType = sniffVendorLogoType(bytes);
		if (contentType) return { bytes, contentType };
	}
	return null;
}
