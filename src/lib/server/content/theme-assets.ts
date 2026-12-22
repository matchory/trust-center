import { error, fail, type ActionFailure } from '@sveltejs/kit';
import { FONT_WEIGHTS, LOGO_CONTENT_TYPES } from '../../content-types';
import type { AdminActionFailure } from '../admin/actions';
import { getConfig } from '../config';
import { STORED_BYTES_CSP } from '../http/stored-bytes';
import { getStorage, newStorageKey, StorageObjectNotFound } from '../storage';
import { readUpload, UploadRejected } from '../upload';
import type { Branding } from './branding';
import { sniffFontType } from './theme';

const MAX_FONT_BYTES = 1_048_576;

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
	'fonts' | 'logoStorageKey' | 'logoContentType' | 'darkLogoStorageKey' | 'darkLogoContentType'
>;

export type AssetOutcome =
	| {
			ok: true;
			assets: ThemeAssets;
			written: string[];
			replaced: string[];
			logoReplaced: boolean;
	  }
	| { ok: false; failure: ActionFailure<AdminActionFailure> };

/**
 * The caller deletes `replaced` after the save, or `written` if the save fails, so the setting never
 * points at a missing object.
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

		// Checked before any byte is read into memory.
		const bytes = file.size <= MAX_FONT_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
		const contentType = bytes && sniffFontType(bytes);
		if (!bytes || !contentType) {
			return refuse(fail<AdminActionFailure>(400, { field: `font${weight}` }));
		}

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

	// Without a face for 400, `fontFaceCss` declares none of them.
	if (Object.keys(fonts).length > 0 && !fonts['400']) {
		return refuse(fail<AdminActionFailure>(400, { field: 'font400' }));
	}

	if (form.get('removeLogoDark') && darkLogoStorageKey) {
		replaced.push(darkLogoStorageKey);
		darkLogoStorageKey = null;
		darkLogoContentType = null;
	}

	for (const slot of ['logoDark', 'logo'] as const) {
		if (!hasFile(form.get(slot))) continue;

		try {
			const upload = await readUpload(form, slot, {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: LOGO_CONTENT_TYPES
			});

			const key = newStorageKey();
			await getStorage().put(key, upload.bytes);
			written.push(key);

			const contentType = upload.contentType as NonNullable<Branding['logoContentType']>;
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
