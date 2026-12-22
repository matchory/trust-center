import { error, fail, type ActionFailure } from '@sveltejs/kit';
import { LOGO_CONTENT_TYPES } from '../../content-types';
import {
	coversRegular,
	fontFaceKey,
	fontFilesTooLarge,
	MAX_FONT_FACES,
	MAX_FONT_SOURCE_BYTES,
	overlaps
} from '../../font-faces';
import type { AdminActionFailure } from '../admin/actions';
import { getConfig } from '../config';
import { STORED_BYTES_CSP } from '../http/stored-bytes';
import { getStorage, newStorageKey, StorageObjectNotFound } from '../storage';
import { readUpload, UploadRejected } from '../upload';
import { logoVersion, type Branding, type FontFace } from './branding';
import { downloadGoogleFamily } from './google-fonts';
import { sniffFontType, sniffLogoType } from './theme';
import { servedFace, type ServedFace } from './woff2';

const hasFile = (value: FormDataEntryValue | null): value is File =>
	value instanceof File && value.size > 0;

export const discard = (keys: string[]) =>
	Promise.all(
		keys.map((key) =>
			getStorage()
				.delete(key)
				.catch(() => undefined)
		)
	);

export type ThemeAssets = Pick<
	Branding,
	| 'fontFaces'
	| 'googleFont'
	| 'logoStorageKey'
	| 'logoContentType'
	| 'darkLogoStorageKey'
	| 'darkLogoContentType'
>;

export type FontRefusal = {
	field: 'fontFiles' | 'googleFamily' | 'fontFaces';
	message:
		| 'font-both'
		| 'font-not-font'
		| 'font-file-too-large'
		| 'font-total-too-large'
		| 'font-unreadable'
		| 'font-duplicate'
		| 'font-too-many'
		| 'font-regular'
		| 'font-unknown'
		| 'font-unavailable'
		| 'font-too-large';
	file?: string;
	other?: string;
};

export type AssetOutcome =
	| {
			ok: true;
			assets: ThemeAssets;
			written: string[];
			replaced: string[];
			logoReplaced: boolean;
	  }
	| { ok: false; failure: ActionFailure<AdminActionFailure | FontRefusal> };

/**
 * The caller deletes `replaced` after the save, or `written` if the save fails, so the setting never
 * points at a missing object.
 */
export async function applyThemeAssets(form: FormData, current: Branding): Promise<AssetOutcome> {
	let { logoStorageKey, logoContentType, darkLogoStorageKey, darkLogoContentType } = current;
	const written: string[] = [];
	const replaced: string[] = [];
	let logoReplaced = false;

	const refuse = async (
		failure: ActionFailure<AdminActionFailure | FontRefusal>
	): Promise<AssetOutcome> => {
		await discard(written);
		return { ok: false, failure };
	};

	const typeface = await applyTypeface(form, current);
	if (!typeface.ok) return refuse(fail(400, typeface.refusal));
	const { fontFaces, googleFont } = typeface;
	written.push(...typeface.written);
	replaced.push(...typeface.replaced);

	for (const slot of ['logoDark', 'logo'] as const) {
		if (!hasFile(form.get(slot))) continue;

		try {
			const upload = await readUpload(form, slot, {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: LOGO_CONTENT_TYPES
			});

			// Never the declared type: the stored one is served verbatim under `nosniff`.
			const contentType = sniffLogoType(upload.bytes);
			if (!contentType) throw new UploadRejected('not an SVG, PNG or WebP image', 'type');

			const key = newStorageKey();
			await getStorage().put(key, upload.bytes);
			written.push(key);

			if (slot === 'logoDark') {
				if (darkLogoStorageKey) replaced.push(darkLogoStorageKey);
				darkLogoStorageKey = key;
				darkLogoContentType = contentType;
			} else {
				if (logoStorageKey) replaced.push(logoStorageKey);
				logoStorageKey = key;
				logoContentType = contentType;
				logoReplaced = true;
			}
		} catch (cause) {
			if (cause instanceof UploadRejected) {
				return refuse(fail<AdminActionFailure>(400, { field: slot, message: cause.reason }));
			}
			await discard(written);
			throw cause;
		}
	}

	return {
		ok: true,
		assets: {
			fontFaces,
			googleFont,
			logoStorageKey,
			logoContentType,
			darkLogoStorageKey,
			darkLogoContentType
		},
		written,
		replaced,
		logoReplaced
	};
}

type TypefaceOutcome =
	| {
			ok: true;
			fontFaces: FontFace[];
			googleFont: Branding['googleFont'];
			written: string[];
			replaced: string[];
	  }
	| { ok: false; refusal: FontRefusal };

const refusal = (
	field: FontRefusal['field'],
	message: FontRefusal['message'],
	about: Pick<FontRefusal, 'file' | 'other'> = {}
): TypefaceOutcome => ({ ok: false, refusal: { field, message, ...about } });

/** Checks every file before storing any, so a refusal has written nothing. */
async function applyTypeface(form: FormData, current: Branding): Promise<TypefaceOutcome> {
	const family = String(form.get('googleFamily') ?? '').trim();
	const files = form.getAll('fontFiles').filter(hasFile);

	if (family && files.length > 0) return refusal('googleFamily', 'font-both');

	if (family) {
		const download = await downloadGoogleFamily(family);
		if (!download.ok) return refusal('googleFamily', `font-${download.reason}`, { file: family });
		const faces = download.faces.map((face) => ({ ...face, fileName: null }));
		return store(faces, current.fontFaces, {
			family: download.family,
			licence: download.licence
		});
	}

	if (files.length === 0) {
		return {
			ok: true,
			fontFaces: current.fontFaces,
			googleFont: current.googleFont,
			written: [],
			replaced: []
		};
	}

	if (fontFilesTooLarge(files)) return refusal('fontFiles', 'font-total-too-large');

	const kept = current.googleFont ? [] : current.fontFaces;
	if (kept.length + files.length > MAX_FONT_FACES) return refusal('fontFiles', 'font-too-many');
	const oversize = files.find((file) => file.size > MAX_FONT_SOURCE_BYTES);
	if (oversize) {
		return refusal('fontFiles', 'font-file-too-large', { file: oversize.name.slice(0, 255) });
	}

	const added: (ServedFace & { fileName: string })[] = [];
	for (const upload of files) {
		const file = upload.name.slice(0, 255);
		const bytes = new Uint8Array(await upload.arrayBuffer());
		if (!sniffFontType(bytes)) return refusal('fontFiles', 'font-not-font', { file });
		const face = await servedFace(bytes);
		if (face === 'unreadable') return refusal('fontFiles', 'font-unreadable', { file });
		if (face === 'too-large') return refusal('fontFiles', 'font-file-too-large', { file });
		const clash = [...kept, ...added].find((other) => overlaps(other, face));
		if (clash) {
			return refusal('fontFiles', 'font-duplicate', { file, other: clash.fileName ?? undefined });
		}
		added.push({ ...face, fileName: file });
	}

	if (![...kept, ...added].some(coversRegular)) return refusal('fontFiles', 'font-regular');

	const outcome = await store(added, current.googleFont ? current.fontFaces : [], null);
	return outcome.ok ? { ...outcome, fontFaces: [...kept, ...outcome.fontFaces] } : outcome;
}

async function store(
	faces: (ServedFace & { fileName: string | null })[],
	replacing: FontFace[],
	googleFont: Branding['googleFont']
): Promise<TypefaceOutcome> {
	const written: string[] = [];
	const stored: FontFace[] = [];
	try {
		for (const { bytes, contentType, weight, style, fileName } of faces) {
			const key = newStorageKey();
			const { sha256 } = await getStorage().put(key, bytes);
			written.push(key);
			stored.push({ storageKey: key, contentType, sha256, weight, style, fileName });
		}
	} catch (cause) {
		await discard(written);
		throw cause;
	}
	return {
		ok: true,
		fontFaces: stored,
		googleFont,
		written,
		replaced: replacing.map((face) => face.storageKey)
	};
}

export function withoutFace(
	current: Branding,
	key: string
):
	| { fontFaces: FontFace[]; googleFont: Branding['googleFont']; removed: FontFace[] }
	| FontRefusal
	| null {
	const removed =
		key === 'all'
			? current.fontFaces
			: current.fontFaces.filter((face) => fontFaceKey(face) === key);
	if (removed.length === 0) return null;
	const fontFaces = current.fontFaces.filter((face) => !removed.includes(face));
	if (fontFaces.length > 0 && !fontFaces.some(coversRegular)) {
		return { field: 'fontFaces', message: 'font-regular' };
	}
	return { fontFaces, googleFont: fontFaces.length > 0 ? current.googleFont : null, removed };
}

/** Any version but the current one is answered with what is stored now, so not for good. */
export function versionedCacheControl(url: URL, version: string | null): string {
	return version !== null && url.searchParams.get('v') === version
		? 'public, max-age=31536000, immutable'
		: 'public, max-age=60';
}

export const logoCacheControl = (url: URL, storageKey: string | null): string =>
	versionedCacheControl(url, storageKey === null ? null : logoVersion(storageKey));

/** Never sniffs a missing content type: that is how an SVG becomes a script. */
export async function serveThemeAsset(
	storageKey: string | null | undefined,
	contentType: string | null | undefined,
	cacheControl: string
): Promise<Response> {
	if (!storageKey || !contentType) error(404, 'Not found');

	let body: ReadableStream<Uint8Array>;
	try {
		body = await getStorage().stream(storageKey);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}

	return new Response(body, {
		headers: {
			'content-type': contentType,
			'cache-control': cacheControl,
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
}
