/**
 * Small images that pass the vendor-logo sniffer, built from their formats'
 * own structure: a 1×1 PNG, an ICO wrapping it, a JPEG's header up to its
 * frame size, and a lossless WebP's header.
 */
export const PNG_1PX = new Uint8Array(
	Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		'base64'
	)
);

function le32(value: number) {
	return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
}

/** ICONDIR, one entry of 1×1 at 32 bits, and the PNG it points at. */
export const ICO_1PX = new Uint8Array([
	0,
	0,
	1,
	0,
	1,
	0,
	1,
	1,
	0,
	0,
	1,
	0,
	32,
	0,
	...le32(PNG_1PX.length),
	...le32(22),
	...PNG_1PX
]);

/** SOI, an APP0 segment, and a baseline frame header of 1×1, three components. */
export const JPEG_HEADER = new Uint8Array([
	0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
	0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 1, 0x11, 0, 2,
	0x11, 0, 3, 0x11, 0
]);

/** RIFF … WEBP with a lossless chunk: its signature byte and the packed size. */
export const WEBP_LOSSLESS = new Uint8Array([
	...Buffer.from('RIFF'),
	...le32(18),
	...Buffer.from('WEBPVP8L'),
	...le32(5),
	0x2f,
	0,
	0,
	0,
	0,
	0
]);
