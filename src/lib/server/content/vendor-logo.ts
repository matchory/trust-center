import type { VendorLogoContentType } from '../../content-types';
import { sameSite } from '../domain';
import { guardedFetch, type GuardedFetchOptions, type PinnedResponse } from '../oauth/fetch-guard';
import { sniffVendorLogoType } from './vendor-logo-sniff';

/* No SVG: markup from a stranger's site is not kept. */

const PAGE_MAX_BYTES = 256 * 1024;
export const FETCHED_LOGO_MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const MAX_DECLARED = 3;
export const FETCH_DEADLINE_MS = 8000;
/** Per person: too few to use this server as a fetcher. */
export const LOGO_FETCH_LIMIT = 30;
export const LOGO_FETCH_WINDOW_SECONDS = 10 * 60;

const ACCEPTED: Record<string, VendorLogoContentType> = {
	'image/png': 'image/png',
	'image/webp': 'image/webp',
	'image/jpeg': 'image/jpeg',
	'image/x-icon': 'image/x-icon',
	'image/vnd.microsoft.icon': 'image/x-icon'
};

export interface FetchedLogo {
	bytes: Uint8Array;
	contentType: VendorLogoContentType;
}

export type LogoFetchOptions = Pick<GuardedFetchOptions, 'fetchDocument' | 'resolveHost'> & {
	deadlineMs?: number;
	now?: () => number;
};

interface Icon {
	url: URL;
	size: number;
}

/** Bounded names: an open run is tried from each of its letters, which is quadratic. */
const ATTRIBUTE = /(?<![a-zA-Z-])([a-zA-Z-]{1,32})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

const MAX_TAG = 4096;

/** Not one pattern: a stranger's page could make it, or an unbounded `ATTRIBUTE`, run for minutes. */
function* linkTags(head: string): Generator<string> {
	const start = /<link\b/gi;
	while (start.exec(head)) {
		const from = start.lastIndex;
		const end = head.indexOf('>', from);
		if (end === -1) return;
		if (end - from <= MAX_TAG) yield head.slice(from, end);
		start.lastIndex = end;
	}
}

const ENTITY: Record<string, string> = {
	'&amp;': '&',
	'&quot;': '"',
	'&#39;': "'",
	'&apos;': "'",
	'&lt;': '<',
	'&gt;': '>'
};

/** In one pass: one after another, `&amp;lt;` would be unescaped twice. */
function unescapeHtml(value: string): string {
	return value.replace(
		/&(?:amp|quot|#39|apos|lt|gt);/gi,
		(entity) => ENTITY[entity.toLowerCase()]!
	);
}

export function declaredIcons(html: string, page: URL, domain: string): URL[] {
	const head = html.split(/<\/head\s*>/i, 1)[0]!;
	const icons: Icon[] = [];
	for (const tag of linkTags(head)) {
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

		if (url.pathname.toLowerCase().endsWith('.svg')) continue;

		const sizes = (attributes.get('sizes') ?? '').toLowerCase();
		const declared = Math.max(
			0,
			...[...sizes.matchAll(/(\d{1,5})x(\d{1,5})/g)].map((size) => Math.max(+size[1]!, +size[2]!))
		);
		// 180 is Apple's default; a plain icon is usually 16 or 32.
		const size = declared || (touch ? 180 : 32);
		icons.push({ url, size });
	}
	const seen = new Set<string>();
	return icons
		.sort((a, b) => b.size - a.size)
		.map((icon) => icon.url)
		.filter((url) => !seen.has(url.href) && !!seen.add(url.href));
}

function allowed(url: URL, domain: string): boolean {
	return (
		url.protocol === 'https:' &&
		url.port === '' &&
		url.username === '' &&
		url.password === '' &&
		sameSite(url.hostname, domain)
	);
}

/** `none`: the site answered without a usable icon. `failed`: it never answered. */
export type LogoLookup =
	{ logo: FetchedLogo; reason?: undefined } | { logo: null; reason: 'none' | 'failed' };

export async function fetchVendorLogo(
	domain: string,
	opts: LogoFetchOptions = {}
): Promise<LogoLookup> {
	// A host's lookup has a timeout of its own, which could outlast the deadline.
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<LogoLookup>((resolve) => {
		timer = setTimeout(
			() => resolve({ logo: null, reason: 'failed' }),
			opts.deadlineMs ?? FETCH_DEADLINE_MS
		);
	});
	try {
		return await Promise.race([search(domain, opts), late]);
	} finally {
		clearTimeout(timer);
	}
}

async function search(domain: string, opts: LogoFetchOptions): Promise<LogoLookup> {
	const now = opts.now ?? Date.now;
	const deadline = now() + (opts.deadlineMs ?? FETCH_DEADLINE_MS);
	let answered = false;
	let late = false;

	const follow = async (
		start: URL,
		limits: { accept: string; maxBytes: number; partial?: boolean }
	): Promise<{ url: URL; response: PinnedResponse } | null> => {
		let url = start;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
			const timeoutMs = deadline - now();
			if (timeoutMs <= 0) {
				late = true;
				return null;
			}
			if (!allowed(url, domain)) return null;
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
			answered = true;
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
		if (contentType) return { logo: { bytes, contentType } };
	}
	return { logo: null, reason: answered && !late ? 'none' : 'failed' };
}
