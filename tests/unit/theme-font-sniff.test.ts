import { describe, expect, it } from 'vitest';
import { sniffFontType } from '../../src/lib/server/content/theme';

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
