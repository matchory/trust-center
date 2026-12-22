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

	const ILLUSTRATOR = (entities: string) =>
		`<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
${entities}
]>
`;
	const NAMESPACES = `	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_svg "http://www.w3.org/2000/svg">
	<!ENTITY ns_xlink 'http://www.w3.org/1999/xlink'>`;

	it('reads an SVG as Illustrator writes it, with its namespaces as entities', () => {
		expect(sniffLogoType(bytes(`${ILLUSTRATOR(NAMESPACES)}<svg xmlns="&ns_svg;">`))).toBe(
			'image/svg+xml'
		);
		expect(sniffLogoType(bytes('<!DOCTYPE svg [ <!-- none --> ]><svg>'))).toBe('image/svg+xml');
	});

	it('reads an SVG after further processing instructions', () => {
		expect(
			sniffLogoType(
				bytes('<?xml version="1.0"?>\n<?xml-stylesheet href="a>b.css" type="text/css"?>\n<svg>')
			)
		).toBe('image/svg+xml');
		expect(sniffLogoType(bytes('<?xml version="1.0"><svg>'))).toBeNull();
	});

	it('refuses a doctype whose entities reach outside the file, hold markup or expand', () => {
		for (const entities of [
			'<!ENTITY x SYSTEM "file:///etc/passwd">',
			'<!ENTITY x PUBLIC "x" "https://elsewhere.example/x">',
			'<!ENTITY % x SYSTEM "https://elsewhere.example/x.dtd"> %x;',
			'<!ENTITY x "<script>alert(1)</script>">',
			'<!ENTITY x "&#60;script&#62;">',
			'<!ENTITY a "aaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">',
			'<!ATTLIST svg onload CDATA "alert(1)">',
			'<!ENTITY x "]><svg>'
		]) {
			expect(sniffLogoType(bytes(`${ILLUSTRATOR(entities)}<svg>`)), entities).toBeNull();
		}
	});

	it('refuses another document behind the same header', () => {
		for (const root of ['<html><svg>', '<script>', '<?php ?><html>', ']><svg>', '']) {
			expect(sniffLogoType(bytes(`${ILLUSTRATOR(NAMESPACES)}${root}`)), root).toBeNull();
		}
	});

	it('refuses what is none of the three, whatever it was declared as', () => {
		expect(sniffLogoType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBeNull(); // JPEG
		expect(sniffLogoType(bytes('<html><svg></svg></html>'))).toBeNull();
		expect(sniffLogoType(bytes('<svgfoo>'))).toBeNull();
		expect(sniffLogoType(new Uint8Array([]))).toBeNull();
		expect(sniffLogoType(bytes('<!-- never closed <svg>'))).toBeNull();
	});

	it('answers at once for a file of nothing but comments', () => {
		const started = performance.now();
		expect(sniffLogoType(bytes('<!---->'.repeat(26) + 'x'))).toBeNull();
		expect(sniffLogoType(bytes('<!---->'.repeat(26) + '<svg>'))).toBe('image/svg+xml');
		for (const opening of ['<!DOCTYPE svg [', '<!DOCTYPE svg [<!ENTITY x "', '<?', '<!DOCTYPE ']) {
			expect(sniffLogoType(bytes(opening.repeat(4096)))).toBeNull();
		}
		expect(sniffLogoType(bytes(`<!DOCTYPE svg [${'<!ENTITY x "">'.repeat(4096)}`))).toBeNull();
		expect(performance.now() - started).toBeLessThan(100);
	});
});
