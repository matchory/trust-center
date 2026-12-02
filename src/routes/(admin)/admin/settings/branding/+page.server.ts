import { fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { AdminActionFailure } from '$lib/server/admin/actions';
import { recordEvent } from '$lib/server/audit';
import { getConfig } from '$lib/server/config';
import {
	BRANDING_SETTING_KEY,
	getBranding,
	parseBranding,
	setBranding,
	type Branding
} from '$lib/server/content/branding';
import { sniffFontType } from '$lib/server/content/theme';
import { getDb } from '$lib/server/db/instance';
import { setting } from '$lib/server/db/schema';
import { clientIp } from '$lib/server/http/client-ip';
import { getStorage, newStorageKey } from '$lib/server/storage';
import { readUpload, UploadRejected } from '$lib/server/upload';
import type { Actions, PageServerLoad } from './$types';

const LOGO_TYPES = ['image/png', 'image/svg+xml', 'image/webp'] as const;
const FONT_WEIGHTS = ['300', '400', '500', '600', '700'] as const;
const MAX_FONT_BYTES = 1_048_576;

const hasFile = (value: FormDataEntryValue | null): value is File =>
	value instanceof File && value.size > 0;

/** Best effort by design: an orphaned object is harmless, a failed save is not. */
const discard = (keys: string[]) =>
	Promise.all(
		keys.map((key) =>
			getStorage()
				.delete(key)
				.catch(() => undefined)
		)
	);

export const load: PageServerLoad = async () => {
	const db = getDb();

	const [branding, row] = await Promise.all([
		getBranding(db),
		db
			.select({ updatedAt: setting.updatedAt })
			.from(setting)
			.where(eq(setting.key, BRANDING_SETTING_KEY))
			.limit(1)
	]);

	// A7's last-saved line. Null before anything was ever saved, which is a real
	// state on a fresh deployment and reads as "never" rather than as an epoch.
	return { branding, updatedAt: row[0]?.updatedAt ?? null };
};

const optionalText = (value: FormDataEntryValue | null): string | null =>
	String(value ?? '').trim() || null;

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const db = getDb();
		const current = await getBranding(db);

		// Start from what is stored: a form that posts no file for a slot means
		// "leave it", so only the slots this submission touches are changed. The
		// asset work comes before the logo's so a refusal here has not yet
		// replaced a logo that the saved setting still points at.
		const fonts = { ...current.fonts };
		let darkLogoStorageKey = current.darkLogoStorageKey;
		let darkLogoContentType = current.darkLogoContentType;
		const written: string[] = [];
		const replaced: string[] = [];

		for (const weight of FONT_WEIGHTS) {
			const field = `font${weight}`;
			const old = fonts[weight];

			if (form.get(`removeFont${weight}`) && old) {
				replaced.push(old.storageKey);
				delete fonts[weight];
			}

			const file = form.get(field);
			if (!hasFile(file)) continue;

			// Size first: it is checked before any byte is read into memory.
			const bytes = file.size <= MAX_FONT_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
			const contentType = bytes && sniffFontType(bytes);
			if (!bytes || !contentType) {
				await discard(written);
				return fail<AdminActionFailure>(400, { field });
			}

			const key = newStorageKey();
			const stored = await getStorage().put(key, bytes);
			written.push(key);

			const previous = fonts[weight];
			if (previous) replaced.push(previous.storageKey);
			fonts[weight] = { storageKey: key, contentType, sha256: stored.sha256 };
		}

		// A face for weight 400 is what every other weight hangs off (see
		// fontFaceCss); without it none would be declared, so refuse rather than
		// store files that can never render.
		if (Object.keys(fonts).length > 0 && !fonts['400']) {
			await discard(written);
			return fail<AdminActionFailure>(400, { field: 'font400' });
		}

		if (form.get('removeLogoDark') && darkLogoStorageKey) {
			replaced.push(darkLogoStorageKey);
			darkLogoStorageKey = null;
			darkLogoContentType = null;
		}

		if (hasFile(form.get('logoDark'))) {
			try {
				const upload = await readUpload(form, 'logoDark', {
					maxBytes: getConfig().maxUploadBytes,
					allowedTypes: LOGO_TYPES
				});

				const key = newStorageKey();
				await getStorage().put(key, upload.bytes);
				written.push(key);

				if (darkLogoStorageKey) replaced.push(darkLogoStorageKey);
				darkLogoStorageKey = key;
				darkLogoContentType = upload.contentType as Branding['darkLogoContentType'];
			} catch (cause) {
				await discard(written);
				if (cause instanceof UploadRejected) return fail(400, { message: cause.message });
				throw cause;
			}
		}

		let logoStorageKey = current.logoStorageKey;
		let logoContentType = current.logoContentType;
		let uploaded = false;

		// The file field is optional: an empty one means "keep the current logo",
		// which is why readUpload's "no file" rejection is not an error here.
		if (form.get('logo') instanceof File && (form.get('logo') as File).size > 0) {
			try {
				const upload = await readUpload(form, 'logo', {
					maxBytes: getConfig().maxUploadBytes,
					allowedTypes: LOGO_TYPES
				});

				const key = newStorageKey();
				await getStorage().put(key, upload.bytes);

				const previous = logoStorageKey;
				logoStorageKey = key;
				logoContentType = upload.contentType as Branding['logoContentType'];
				uploaded = true;

				// Only after the replacement is safely stored.
				if (previous) await getStorage().delete(previous);
			} catch (cause) {
				await discard(written);
				if (cause instanceof UploadRejected) return fail(400, { message: cause.message });
				throw cause;
			}
		}

		let branding: Branding;
		try {
			branding = parseBranding({
				organizationName: String(form.get('organizationName') ?? '').trim(),
				primaryColor: form.get('primaryColor'),
				surfaceColor: form.get('surfaceColor'),
				inkColor: form.get('inkColor'),
				logoStorageKey,
				logoContentType,
				fonts,
				darkLogoStorageKey,
				darkLogoContentType,
				imprintUrl: optionalText(form.get('imprintUrl')),
				privacyUrl: optionalText(form.get('privacyUrl')),
				contactEmail: optionalText(form.get('contactEmail'))
			});
		} catch {
			await discard(written);
			return fail(400, { message: 'invalid' });
		}

		try {
			await setBranding(db, branding);
		} catch (cause) {
			await discard(written);
			throw cause;
		}

		// Only now that the setting points at the replacements.
		await discard(replaced);

		// Field names only, never values: contactEmail is personal data, and an
		// audit row can never be corrected once written.
		const changed = (Object.keys(branding) as (keyof Branding)[]).filter(
			(key) => JSON.stringify(branding[key]) !== JSON.stringify(current[key])
		);

		await recordEvent(db, {
			action: 'settings.branding.updated',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'setting',
			subjectId: 'branding',
			ip: clientIp(event) ?? undefined,
			meta: { changed, logoReplaced: uploaded }
		});

		return { saved: true };
	}
};
