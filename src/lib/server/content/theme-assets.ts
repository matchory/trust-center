import { error, fail, type ActionFailure } from '@sveltejs/kit';
import { LOGO_CONTENT_TYPES } from '../../content-types';
import {
	coversRegular,
	fontFaceKey,
	fontFilesTooLarge,
	MAX_FONT_BYTES,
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
import { readFontMetadata, type FontMetadata } from './font-metadata';
import { downloadGoogleFamily } from './google-fonts';
import { sniffFontType, sniffLogoType } from './theme';
import { toWoff2 } from './woff2';

// Where the limits live now, shared with the page; importers keep this path.
export { MAX_FONT_BYTES } from '../../font-faces';

const hasFile = (value: FormDataEntryValue | null): value is File =>
	value instanceof File && value.size > 0;

/** Best effort by design: an orphaned object is harmless, a failed save is not. */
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

/**
 * Why a typeface was refused, for the page to say in a sentence: `file` names
 * the upload it is about, and `other` the face it collides with.
 */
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
			/** Objects this request stored: discarded if the save does not follow. */
			written: string[];
			/** Objects the saved setting no longer points at: discarded after the save. */
			replaced: string[];
			logoReplaced: boolean;
	  }
	| { ok: false; failure: ActionFailure<AdminActionFailure | FontRefusal> };

/**
 * Applies the file slots of the branding form to what is stored. A slot with no
 * file means "leave it", so only what this submission touches changes.
 *
 * Nothing replaced is deleted here: the caller deletes `replaced` after the
 * setting is saved and `written` if it is not, so a refusal anywhere leaves the
 * setting pointing at objects that still exist and no new object orphaned. On
 * refusal this has already discarded `written`.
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

	// The file field is optional: an empty one means "keep the current logo",
	// which is why readUpload's "no file" rejection is not an error here.
	for (const slot of ['logoDark', 'logo'] as const) {
		if (!hasFile(form.get(slot))) continue;

		try {
			const upload = await readUpload(form, slot, {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: LOGO_CONTENT_TYPES
			});

			// The stored type comes from the bytes, never the declared one: it is
			// served verbatim under `nosniff`.
			const contentType = sniffLogoType(upload.bytes);
			if (!contentType) throw new UploadRejected('This file is not an SVG, PNG or WebP image.');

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
				return refuse(fail<AdminActionFailure>(400, { field: slot, message: cause.message }));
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

/**
 * The typeface a submission asks for. A Google Fonts family (`googleFamily`,
 * set only when the picker's choice differs from what is stored) replaces the
 * whole typeface with its downloaded faces. Uploaded files (`fontFiles`, any
 * number in one field) join the uploaded faces already stored, each mapped by
 * the weight and style its own tables give, or replace a Google family, since
 * faces of two families under one name would set a page in both. Neither
 * leaves the typeface as it is.
 *
 * Every file is read and checked before any is stored, so a refusal has
 * written nothing; a storage failure part-way discards what was stored.
 */
async function applyTypeface(form: FormData, current: Branding): Promise<TypefaceOutcome> {
	const family = String(form.get('googleFamily') ?? '').trim();
	const files = form.getAll('fontFiles').filter(hasFile);

	if (family && files.length > 0) return refusal('googleFamily', 'font-both');

	if (family && family !== current.googleFont?.family) {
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

	// The page refuses this before sending; a submission without JavaScript, or
	// under a raised BODY_SIZE_LIMIT, still arrives.
	if (fontFilesTooLarge(files)) return refusal('fontFiles', 'font-total-too-large');

	const kept = current.googleFont ? [] : current.fontFaces;
	const added: (FontMetadata & { bytes: Uint8Array; fileName: string })[] = [];
	for (const upload of files) {
		const file = upload.name.slice(0, 255);
		// Size first: it is checked before any byte is read into memory.
		if (upload.size > MAX_FONT_SOURCE_BYTES) {
			return refusal('fontFiles', 'font-file-too-large', { file });
		}
		const bytes = new Uint8Array(await upload.arrayBuffer());
		if (!sniffFontType(bytes)) return refusal('fontFiles', 'font-not-font', { file });
		const metadata = readFontMetadata(bytes);
		if (!metadata) return refusal('fontFiles', 'font-unreadable', { file });
		// Served as WOFF2 whatever it arrived as, and held to the limit as served.
		const woff2 = await toWoff2(bytes);
		if (!woff2) return refusal('fontFiles', 'font-unreadable', { file });
		if (woff2.length > MAX_FONT_BYTES) {
			return refusal('fontFiles', 'font-file-too-large', { file });
		}
		const clash = [...kept, ...added].find((face) => overlaps(face, metadata));
		if (clash) {
			return refusal('fontFiles', 'font-duplicate', { file, other: clash.fileName ?? undefined });
		}
		added.push({ ...metadata, contentType: 'font/woff2', bytes: woff2, fileName: file });
	}

	if (kept.length + added.length > MAX_FONT_FACES) return refusal('fontFiles', 'font-too-many');
	if (![...kept, ...added].some(coversRegular)) return refusal('fontFiles', 'font-regular');

	const outcome = await store(added, current.googleFont ? current.fontFaces : [], null);
	return outcome.ok ? { ...outcome, fontFaces: [...kept, ...outcome.fontFaces] } : outcome;
}

/** Stores new faces; `replacing` are the stored faces they take the place of. */
async function store(
	faces: (FontMetadata & { bytes: Uint8Array; fileName: string | null })[],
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

/**
 * The typeface without one face (`all` for every face), or a refusal when what
 * is left would have no face for the portal's body text. Answers null when the
 * face is already gone.
 */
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

/**
 * How long a theme asset's response may be kept. A request at the current
 * version (`?v=` from `pageBranding` or `fontFaceUrl`) names one stored
 * object, which never changes, so it is kept for good. Any other request,
 * unversioned (the favicon's redirect) or at a version since replaced (a
 * cached page's old address), is answered with what is stored now, which may
 * change at any time, so briefly.
 */
export function versionedCacheControl(url: URL, version: string | null): string {
	return version !== null && url.searchParams.get('v') === version
		? 'public, max-age=31536000, immutable'
		: 'public, max-age=60';
}

/** A logo's: its version is the digest of its storage key. */
export const logoCacheControl = (url: URL, storageKey: string | null): string =>
	versionedCacheControl(url, storageKey === null ? null : logoVersion(storageKey));

/**
 * A stored theme asset as a response: the logos and the typefaces go through
 * the storage port like every other stored object, so no publicly reachable
 * URL to storage exists (spec §6.5). Unlike the document endpoint this writes
 * no audit event (a logo is a page asset, not a document access), which is
 * why it may be cached.
 *
 * A record with a key but no content type is incomplete, not a reason to
 * guess: sniffing an operator-supplied file is how an SVG becomes a script.
 */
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
