import type { VendorLogoContentType } from '../../content-types';

/*
 * These bytes come from strangers' websites and are served under the type found here, so a
 * signature is not enough: each format is walked to the image's own dimensions.
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const at = (bytes: Uint8Array, offset: number, signature: readonly number[]) =>
	bytes.length >= offset + signature.length &&
	signature.every((byte, index) => bytes[offset + index] === byte);

const ascii = (bytes: Uint8Array, offset: number, text: string) =>
	at(
		bytes,
		offset,
		[...text].map((char) => char.charCodeAt(0))
	);

const u16be = (bytes: Uint8Array, offset: number) => (bytes[offset]! << 8) | bytes[offset + 1]!;
const u32be = (bytes: Uint8Array, offset: number) =>
	((bytes[offset]! << 24) >>> 0) +
	(bytes[offset + 1]! << 16) +
	(bytes[offset + 2]! << 8) +
	bytes[offset + 3]!;
const u16le = (bytes: Uint8Array, offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8);
const u32le = (bytes: Uint8Array, offset: number) =>
	bytes[offset]! +
	(bytes[offset + 1]! << 8) +
	(bytes[offset + 2]! << 16) +
	((bytes[offset + 3]! << 24) >>> 0);

function isPng(bytes: Uint8Array): boolean {
	return (
		at(bytes, 0, PNG_SIGNATURE) &&
		bytes.length >= 24 &&
		u32be(bytes, 8) === 13 &&
		ascii(bytes, 12, 'IHDR') &&
		u32be(bytes, 16) > 0 &&
		u32be(bytes, 20) > 0
	);
}

/** `VP8L` and `VP8X` store sizes less one, so theirs are never zero. */
function isWebp(bytes: Uint8Array): boolean {
	if (!ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBP')) return false;
	if (ascii(bytes, 12, 'VP8 ')) {
		return (
			bytes.length >= 30 &&
			at(bytes, 23, [0x9d, 0x01, 0x2a]) &&
			(u16le(bytes, 26) & 0x3fff) > 0 &&
			(u16le(bytes, 28) & 0x3fff) > 0
		);
	}
	if (ascii(bytes, 12, 'VP8L')) return bytes.length >= 25 && bytes[20] === 0x2f;
	if (ascii(bytes, 12, 'VP8X')) return bytes.length >= 30;
	return false;
}

function isIco(bytes: Uint8Array): boolean {
	if (bytes.length < 6 || !at(bytes, 0, [0, 0, 1, 0])) return false;
	const count = u16le(bytes, 4);
	if (count < 1 || 6 + count * 16 > bytes.length) return false;
	for (let entry = 0; entry < count; entry += 1) {
		const base = 6 + entry * 16;
		const size = u32le(bytes, base + 8);
		const offset = u32le(bytes, base + 12);
		if (size === 0 || offset < 6 + count * 16 || offset + size > bytes.length) return false;
		const image = bytes.subarray(offset, offset + size);
		const bmp =
			image.length >= 40 && u32le(image, 0) === 40 && u32le(image, 4) > 0 && u32le(image, 8) !== 0;
		if (!isPng(image) && !bmp) return false;
	}
	return true;
}

/** C0 to CF, without DHT, JPG and DAC. */
const isSof = (marker: number) =>
	marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function isJpeg(bytes: Uint8Array): boolean {
	if (!at(bytes, 0, [0xff, 0xd8])) return false;
	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) return false;
		const marker = bytes[offset + 1]!;
		if (marker === 0xff) {
			offset += 1;
			continue;
		}
		// These stand alone, with no length.
		if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
			offset += 2;
			continue;
		}
		if (marker === 0xd9 || marker === 0xda) return false;
		const length = u16be(bytes, offset + 2);
		if (length < 2 || offset + 2 + length > bytes.length) return false;
		if (isSof(marker)) {
			return length >= 8 && u16be(bytes, offset + 5) > 0 && u16be(bytes, offset + 7) > 0;
		}
		offset += 2 + length;
	}
	return false;
}

export function sniffVendorLogoType(bytes: Uint8Array): VendorLogoContentType | null {
	if (isPng(bytes)) return 'image/png';
	if (isWebp(bytes)) return 'image/webp';
	if (isIco(bytes)) return 'image/x-icon';
	if (isJpeg(bytes)) return 'image/jpeg';
	return null;
}
