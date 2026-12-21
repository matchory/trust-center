import { describe, expect, it } from 'vitest';
import { domainFromInput } from '../../src/lib/domain';
import { parseDomain, sameSite } from '../../src/lib/server/domain';
import {
	declaredIcons,
	fetchVendorLogo,
	sniffVendorLogoType
} from '../../src/lib/server/content/vendor-logo';
import type { PinnedResponse } from '../../src/lib/server/oauth/fetch-guard';

/*
 * The vendor logo lookup, with the network answered by the test at
 * `guardedFetch`'s two seams: which host resolves to what, and what each
 * request gets. Nothing here leaves the process.
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HTML_PAGE = new TextEncoder().encode('<html><body>not an image</body></html>');

type Answer = Partial<PinnedResponse> & { status: number };

/** A web served from a map of URL → answer; every request is recorded, every host public. */
function web(pages: Record<string, Answer>, addresses: Record<string, string[]> = {}) {
	const asked: string[] = [];
	const resolved: string[] = [];
	return {
		asked,
		resolved,
		opts: {
			resolveHost: async (host: string) => {
				resolved.push(host);
				return addresses[host] ?? ['93.184.216.34'];
			},
			fetchDocument: async (url: URL): Promise<PinnedResponse> => {
				asked.push(url.href);
				const answer = pages[url.href];
				if (!answer) return { status: 404, cacheControl: null, body: '' };
				const bytes = answer.bytes ?? new TextEncoder().encode(answer.body ?? '');
				return {
					cacheControl: null,
					body: answer.body ?? new TextDecoder().decode(bytes),
					bytes,
					contentType: answer.contentType ?? null,
					location: answer.location ?? null,
					...answer
				};
			}
		}
	};
}

const page = (head: string): Answer => ({
	status: 200,
	contentType: 'text/html',
	body: `<!doctype html><html><head>${head}</head><body><link rel="icon" href="/body.png"></body></html>`
});
const image = (bytes: Uint8Array, contentType: string): Answer => ({
	status: 200,
	bytes,
	contentType
});

describe('domainFromInput', () => {
	it('reduces what a person pastes to the host', () => {
		expect(domainFromInput(' https://www.Acme.example/about?x=1#top ')).toBe('www.acme.example');
		expect(domainFromInput('acme.example.')).toBe('acme.example');
		expect(domainFromInput('acme.example:8443')).toBe('acme.example');
		expect(domainFromInput('user@acme.example')).toBe('acme.example');
	});
});

describe('parseDomain', () => {
	it('accepts a hostname and gives an international one as punycode', () => {
		expect(parseDomain('acme.example')).toBe('acme.example');
		expect(parseDomain('Sub.Acme.CO.UK.')).toBe('sub.acme.co.uk');
		expect(parseDomain('bücher.example')).toBe('xn--bcher-kva.example');
	});

	it('refuses addresses, URLs and anything DNS cannot name', () => {
		for (const value of [
			'',
			'localhost',
			'127.0.0.1',
			'10.0.0.1',
			'::1',
			'[::1]',
			'0x7f.1',
			'1.2.3.4.5',
			'https://acme.example',
			'acme.example/path',
			'acme.example:443',
			'-acme.example',
			'acme-.example',
			'acme..example',
			'a'.repeat(64) + '.example',
			'acme.123'
		]) {
			expect(parseDomain(value), value).toBeNull();
		}
	});
});

describe('sameSite', () => {
	it('is the domain and its subdomains, with www set aside', () => {
		expect(sameSite('acme.example', 'acme.example')).toBe(true);
		expect(sameSite('www.acme.example', 'acme.example')).toBe(true);
		expect(sameSite('acme.example', 'www.acme.example')).toBe(true);
		expect(sameSite('cdn.acme.example', 'www.acme.example')).toBe(true);
		expect(sameSite('notacme.example', 'acme.example')).toBe(false);
		expect(sameSite('acme.example.evil.test', 'acme.example')).toBe(false);
		// Never a sibling under a public suffix: the guess this rule refuses to make.
		expect(sameSite('evil.co.uk', 'acme.co.uk')).toBe(false);
	});
});

describe('sniffVendorLogoType', () => {
	it('reads the five types from their bytes and nothing else', () => {
		expect(sniffVendorLogoType(PNG)).toBe('image/png');
		expect(sniffVendorLogoType(ICO)).toBe('image/x-icon');
		expect(sniffVendorLogoType(JPEG)).toBe('image/jpeg');
		expect(sniffVendorLogoType(SVG)).toBe('image/svg+xml');
		expect(sniffVendorLogoType(HTML_PAGE)).toBeNull();
		expect(sniffVendorLogoType(new Uint8Array([0, 0, 2, 0, 1, 0]))).toBeNull();
	});
});

describe('declaredIcons', () => {
	const base = new URL('https://www.acme.example/');

	it("lists the head's icons on the site, largest first, and nothing else", () => {
		const html = `<head>
			<link rel="stylesheet" href="/site.css">
			<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
			<link rel="apple-touch-icon" href="/touch.png">
			<link rel="icon" href="https://cdn.acme.example/logo.svg" type="image/svg+xml">
			<link rel="icon" href="https://tracker.test/icon.png" sizes="512x512">
			<link rel="icon" href="http://www.acme.example/plain.png" sizes="256x256">
			<link rel="icon" href="/a.gif" type="image/gif">
			<link rel="shortcut icon" href="/x.ico?a=1&amp;b=2">
		</head><body><link rel="icon" href="/late.png" sizes="999x999"></body>`;
		expect(declaredIcons(html, base, 'acme.example').map((url) => url.href)).toEqual([
			'https://cdn.acme.example/logo.svg',
			'https://www.acme.example/touch.png',
			'https://www.acme.example/favicon-32.png',
			'https://www.acme.example/x.ico?a=1&b=2'
		]);
	});
});

describe('fetchVendorLogo', () => {
	it('takes the largest declared icon', async () => {
		const { opts, asked } = web({
			'https://acme.example/': page(
				'<link rel="icon" href="/small.png" sizes="16x16"><link rel="apple-touch-icon" href="/touch.png">'
			),
			'https://acme.example/touch.png': image(PNG, 'image/png')
		});
		expect(await fetchVendorLogo('acme.example', opts)).toEqual({
			bytes: PNG,
			contentType: 'image/png'
		});
		expect(asked).toEqual(['https://acme.example/', 'https://acme.example/touch.png']);
	});

	it('follows a redirect within the site, and falls back to /favicon.ico', async () => {
		const { opts, asked } = web({
			'https://acme.example/': { status: 301, location: 'https://www.acme.example/de/' },
			'https://www.acme.example/de/': page(''),
			'https://www.acme.example/favicon.ico': image(ICO, 'image/vnd.microsoft.icon')
		});
		expect(await fetchVendorLogo('acme.example', opts)).toEqual({
			bytes: ICO,
			contentType: 'image/x-icon'
		});
		expect(asked).toEqual([
			'https://acme.example/',
			'https://www.acme.example/de/',
			'https://www.acme.example/favicon.ico'
		]);
	});

	it('never follows a redirect off the site, to plain HTTP or to another port', async () => {
		for (const location of [
			'https://evil.test/',
			'http://acme.example/',
			'https://acme.example:8443/',
			'https://user:pass@acme.example/'
		]) {
			const { opts, asked } = web({
				'https://acme.example/': { status: 302, location },
				'https://acme.example/favicon.ico': { status: 302, location }
			});
			expect(await fetchVendorLogo('acme.example', opts), location).toBeNull();
			expect(asked, location).toEqual([
				'https://acme.example/',
				'https://acme.example/favicon.ico'
			]);
		}
	});

	it('gives up after a few redirects', async () => {
		const pages: Record<string, Answer> = {};
		for (let hop = 0; hop < 10; hop += 1) {
			const from = hop === 0 ? 'https://acme.example/' : `https://acme.example/${hop}`;
			pages[from] = { status: 302, location: `https://acme.example/${hop + 1}` };
		}
		const { opts, asked } = web(pages);
		expect(await fetchVendorLogo('acme.example', opts)).toBeNull();
		// Four requests for the page (the first and three hops), then the favicon.
		expect(asked.filter((url) => url !== 'https://acme.example/favicon.ico')).toHaveLength(4);
	});

	it('refuses an answer of another type, and bytes that are no image whatever they claim', async () => {
		const { opts } = web({
			'https://acme.example/': page(
				'<link rel="icon" href="/a.png" sizes="64x64"><link rel="icon" href="/b.png" sizes="32x32">'
			),
			'https://acme.example/a.png': image(PNG, 'text/html'),
			'https://acme.example/b.png': image(HTML_PAGE, 'image/png'),
			'https://acme.example/favicon.ico': image(HTML_PAGE, 'image/x-icon')
		});
		expect(await fetchVendorLogo('acme.example', opts)).toBeNull();
	});

	it('never asks a host that resolves to a private address', async () => {
		const { opts, asked } = web(
			{ 'https://acme.example/': page('') },
			{ 'acme.example': ['10.0.0.5'] }
		);
		expect(await fetchVendorLogo('acme.example', opts)).toBeNull();
		expect(asked).toEqual([]);
	});

	it('stops at the deadline', async () => {
		let clock = 0;
		const { opts, asked } = web({
			'https://acme.example/': page('<link rel="icon" href="/a.png">'),
			'https://acme.example/a.png': image(PNG, 'image/png')
		});
		const slow = {
			...opts,
			fetchDocument: async (url: URL) => {
				clock += 5000;
				return opts.fetchDocument(url);
			}
		};
		expect(
			await fetchVendorLogo('acme.example', { ...slow, now: () => clock, deadlineMs: 4000 })
		).toBeNull();
		expect(asked).toEqual(['https://acme.example/']);
	});
});
