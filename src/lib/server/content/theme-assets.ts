import { error, fail, type ActionFailure } from '@sveltejs/kit';
import { FONT_WEIGHTS, LOGO_CONTENT_TYPES } from '../../content-types';
import type { AdminActionFailure } from '../admin/actions';
import { getConfig } from '../config';
import { STORED_BYTES_CSP } from '../http/stored-bytes';
import { getStorage, newStorageKey, StorageObjectNotFound } from '../storage';
import { readUpload, UploadRejected } from '../upload';
import { logoVersion, type Branding } from './branding';
import { sniffFontType, sniffLogoType } from './theme';

const MAX_FONT_BYTES = 1_048_576;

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
	'fonts' | 'logoStorageKey' | 'logoContentType' | 'darkLogoStorageKey' | 'darkLogoContentType'
>;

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
	| { ok: false; failure: ActionFailure<AdminActionFailure> };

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
	const fonts = { ...current.fonts };
	let { logoStorageKey, logoContentType, darkLogoStorageKey, darkLogoContentType } = current;
	const written: string[] = [];
	const replaced: string[] = [];
	let logoReplaced = false;

	const refuse = async (failure: ActionFailure<AdminActionFailure>): Promise<AssetOutcome> => {
		await discard(written);
		return { ok: false, failure };
	};

	for (const weight of FONT_WEIGHTS) {
		const old = fonts[weight];

		if (form.get(`removeFont${weight}`) && old) {
			replaced.push(old.storageKey);
			delete fonts[weight];
		}

		const file = form.get(`font${weight}`);
		if (!hasFile(file)) continue;

		// Size first: it is checked before any byte is read into memory.
		const bytes = file.size <= MAX_FONT_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
		const contentType = bytes && sniffFontType(bytes);
		if (!bytes || !contentType) {
			return refuse(fail<AdminActionFailure>(400, { field: `font${weight}` }));
		}

		// A storage failure here must not leave the weights stored earlier in this
		// loop behind, exactly as the logo slots below discard on a throw.
		const key = newStorageKey();
		const stored = await getStorage()
			.put(key, bytes)
			.catch(async (cause: unknown) => {
				await discard(written);
				throw cause;
			});
		written.push(key);

		const previous = fonts[weight];
		if (previous) replaced.push(previous.storageKey);
		fonts[weight] = { storageKey: key, contentType, sha256: stored.sha256 };
	}

	// A face for weight 400 is what every other weight hangs off (see
	// fontFaceCss); without it none would be declared, so refuse rather than
	// store files that can never render.
	if (Object.keys(fonts).length > 0 && !fonts['400']) {
		return refuse(fail<AdminActionFailure>(400, { field: 'font400' }));
	}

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
		assets: { fonts, logoStorageKey, logoContentType, darkLogoStorageKey, darkLogoContentType },
		written,
		replaced,
		logoReplaced
	};
}

/**
 * How long a logo response may be kept. A request at the current version
 * (`?v=` from `pageBranding`) names one stored object, which never changes, so
 * it is kept for good. Any other request, unversioned (the favicon's redirect)
 * or at a version since replaced (a cached page's old address), is answered
 * with the current logo, which may change at any time, so briefly.
 */
export function logoCacheControl(url: URL, storageKey: string | null): string {
	return storageKey !== null && url.searchParams.get('v') === logoVersion(storageKey)
		? 'public, max-age=31536000, immutable'
		: 'public, max-age=60';
}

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
