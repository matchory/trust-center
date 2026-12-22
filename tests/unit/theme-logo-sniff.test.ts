import { describe, expect, it } from 'vitest';
import { sniffLogoType } from '../../src/lib/server/content/theme';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('sniffLogoType', () => {
	it('reads PNG and WebP by their signatures', () => {
		expect(sniffLogoType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(
			'image/png'
		);
		const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
		expect(sniffLogoType(webp)).toBe('image/webp');
	});

	it('reads an SVG after a byte-order mark, a declaration, comments and a doctype', () => {
		expect(sniffLogoType(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml');
		expect(
			sniffLogoType(
				bytes(
					'\ufeff<?xml version="1.0"?>\n<!-- logo -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg>'
				)
			)
		).toBe('image/svg+xml');
	});

	it('refuses what is none of the three, whatever it was declared as', () => {
		expect(sniffLogoType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBeNull(); // JPEG
		expect(sniffLogoType(bytes('<html><svg></svg></html>'))).toBeNull();
		expect(sniffLogoType(bytes('<svgfoo>'))).toBeNull();
		expect(sniffLogoType(new Uint8Array([]))).toBeNull();
		expect(sniffLogoType(bytes('<!-- never closed <svg>'))).toBeNull();
	});

	// One pattern over the whole prologue tried every way to split the comments
	// between its repetitions, and doubled its time with each one.
	it('answers at once for a file of nothing but comments', () => {
		const started = performance.now();
		expect(sniffLogoType(bytes('<!---->'.repeat(26) + 'x'))).toBeNull();
		expect(sniffLogoType(bytes('<!---->'.repeat(26) + '<svg>'))).toBe('image/svg+xml');
		expect(performance.now() - started).toBeLessThan(100);
	});
});
