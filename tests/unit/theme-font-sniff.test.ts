import { describe, expect, it } from 'vitest';
import { sniffFontType, sniffLogoType } from '../../src/lib/server/content/theme';

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => bytes(...[...text].map((char) => char.charCodeAt(0)));

describe('sniffFontType', () => {
	it('recognises each of the four signatures', () => {
		expect(sniffFontType(ascii('wOF2....'))).toBe('font/woff2');
		expect(sniffFontType(ascii('wOFF....'))).toBe('font/woff');
		expect(sniffFontType(bytes(0x00, 0x01, 0x00, 0x00, 0x00))).toBe('font/ttf');
		expect(sniffFontType(ascii('OTTO....'))).toBe('font/otf');
	});

	it('refuses an empty buffer', () => {
		expect(sniffFontType(new Uint8Array())).toBeNull();
	});

	it('refuses a PNG header', () => {
		expect(sniffFontType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBeNull();
	});

	it('refuses a buffer shorter than the signature, even when it is a prefix of one', () => {
		expect(sniffFontType(ascii('wOF'))).toBeNull();
		expect(sniffFontType(bytes(0x00, 0x01, 0x00))).toBeNull();
	});
});

describe('sniffLogoType', () => {
	it('recognises a PNG and a WebP by their bytes', () => {
		expect(sniffLogoType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
		expect(sniffLogoType(ascii('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
	});

	it('refuses an SVG, HTML, a RIFF of another form and a truncated signature', () => {
		expect(sniffLogoType(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
		expect(sniffLogoType(ascii('<!doctype html><script></script>'))).toBeNull();
		expect(sniffLogoType(ascii('RIFF\x10\x00\x00\x00WAVEfmt '))).toBeNull();
		expect(sniffLogoType(ascii('RIFF\x10\x00\x00\x00WEB'))).toBeNull();
		expect(sniffLogoType(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull();
	});
});
