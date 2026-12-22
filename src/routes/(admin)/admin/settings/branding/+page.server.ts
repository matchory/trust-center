import { fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { invalidFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import {
	BRANDING_SETTING_KEY,
	getBranding,
	pageBranding,
	parseBranding,
	setBranding,
	type Branding
} from '#lib/server/content/branding.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { securityTxtExpiry } from '#lib/server/content/security-txt.ts';
import { themeIssues, type ThemeIssue } from '#lib/server/content/theme.ts';
import { MAX_FONT_SOURCE_BYTES } from '#lib/font-faces.ts';
import { googleFontList } from '#lib/server/content/google-fonts.ts';
import {
	applyThemeAssets,
	discard,
	MAX_FONT_BYTES,
	withoutFace,
	type FontRefusal
} from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { setting } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm, toLf } from '#lib/server/http/read-form.ts';
import { themeIssueMessage } from '#lib/theme-issue-message.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

const issueView = (issue: ThemeIssue) => ({
	field: issue.field,
	message: themeIssueMessage(issue.reason)
});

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

	// `updatedAt` is A7's last-saved line and the version both forms send back
	// (see `expectedVersion`); null before anything was ever saved, a real
	// state on a fresh deployment that reads as "never" rather than as an
	// epoch. Issues of the *stored* value: a theme saved before these rules
	// existed keeps rendering, and the page warns until it is corrected.
	return {
		branding: pageBranding(branding),
		locales: getConfig().locales,
		updatedAt: row[0]?.updatedAt ?? null,
		securityExpires: securityTxtExpiry(branding.savedAt),
		issues: themeIssues(branding).map(issueView),
		// The server's own limit, so the page can refuse a logo that is too large
		// before it is sent rather than after.
		maxUploadBytes: getConfig().maxUploadBytes,
		maxFontBytes: MAX_FONT_BYTES,
		maxFontSourceBytes: MAX_FONT_SOURCE_BYTES,
		// Not awaited: the page renders at once and the picker fills in when the
		// list arrives. A cold list is a fetch of about 3 MB from Google, and a
		// deployment that cannot reach Google waits for the timeout.
		googleFontsEnabled: getConfig().googleFonts.enabled,
		googleFonts: googleFontList().then((list) => ({
			live: list.live,
			families: list.families.map(({ family, category }) => ({ family, category }))
		}))
	};
};

const optionalText = (value: FormDataEntryValue | null): string | null =>
	String(value ?? '').trim() || null;

/**
 * One field per enabled locale, `name.{locale}`. A locale the form did not post
 * (one disabled since it was written) keeps its stored text, and an emptied
 * field removes the entry so the portal falls back to the product's string.
 */
function readPerLocale(
	form: FormData,
	name: string,
	carried: Record<string, string>
): Record<string, string> {
	const result = { ...carried };
	for (const locale of getConfig().locales) {
		const field = `${name}.${locale}`;
		if (!form.has(field)) continue;
		const text = optionalText(form.get(field));
		if (text) result[locale] = text;
		else delete result[locale];
	}
	return result;
}

/**
 * Field names only, never values: contactEmail is personal data, and an audit
 * row can never be corrected once written. `savedAt` moves on every save and is
 * not a change an operator made.
 */
// Line breaks aside: a text stored as CRLF comes back from the form as LF, and
// a save that touched nothing would name it.
const comparable = (value: unknown) =>
	JSON.stringify(value, (_key, inner) => (typeof inner === 'string' ? toLf(inner) : inner));
// Over the keys of both: an optional field cleared (a Google family dropped
// with its last face) is absent from `after`, and a scan of its keys alone
// reported the removal as no change at all.
const changedFields = (after: Branding, before: Branding) =>
	([...new Set([...Object.keys(after), ...Object.keys(before)])] as (keyof Branding)[]).filter(
		(key) => key !== 'savedAt' && comparable(after[key]) !== comparable(before[key])
	);

/**
 * The version a form was loaded with: the row's `updated_at`, empty for "no
 * row yet". Undefined, read as stale, for a submission without the field or
 * with one that is not a date: every form of the page sends it, so either is
 * a form this page did not render, and writing it unconditionally could
 * overwrite a save it never saw.
 */
function expectedVersion(form: FormData): Date | null | undefined {
	const value = form.get('version');
	if (typeof value !== 'string') return undefined;
	if (value === '') return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

const stale = () => fail<AdminActionFailure>(409, { field: 'version', message: 'stale' });

/** Writes what a removal leaves, with its event, or null when the page was stale. */
const recordedRemoval = (
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	branding: Branding,
	expectedUpdatedAt: Date | null,
	{ changed, logoReplaced }: { changed: string[]; logoReplaced?: boolean }
) =>
	getDb().transaction(async (tx) => {
		const updatedAt = await setBranding(tx, branding, { expectedUpdatedAt, renew: false });
		if (updatedAt === null) return null;
		await recordEvent(tx, {
			action: 'settings.branding.updated',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'setting',
			subjectId: 'branding',
			ip: clientIp(event) ?? undefined,
			meta: { changed, logoReplaced }
		});
		return updatedAt;
	});

const LOGO_SLOTS = {
	logo: { key: 'logoStorageKey', type: 'logoContentType' },
	logoDark: { key: 'darkLogoStorageKey', type: 'darkLogoContentType' }
} as const;

export const actions: Actions = {
	// Named, not `default`: SvelteKit refuses a default action beside named ones,
	// and the logos' removal is one.
	save: async (event) => {
		const { request, locals } = event;
		const form = await readForm(request);
		const expected = expectedVersion(form);
		if (expected === undefined) return stale();
		const db = getDb();
		const current = await getBranding(db);

		// Every field is read from the form or carried from the stored value, never
		// left to its default: a submission that omits a field (an older form, a
		// script) must not reset what an operator set elsewhere.
		const read = (name: string, carried: unknown) => (form.has(name) ? form.get(name) : carried);
		const readText = (name: string, carried: string | null) =>
			form.has(name) ? optionalText(form.get(name)) : carried;

		// The asset work comes before the logo's so a refusal here has not yet
		// replaced a logo that the saved setting still points at.
		const outcome = await applyThemeAssets(form, current);
		if (!outcome.ok) return outcome.failure;
		const { assets, written, replaced, logoReplaced } = outcome;

		// "Same as accent" is a value of its own: a colour field can only post a
		// colour (or, disabled, nothing at all), so only the checkbox can say "none".
		const actionColor = form.has('actionSameAsAccent')
			? null
			: read('actionColor', current.actionColor);

		let branding: Branding;
		try {
			branding = parseBranding({
				organizationName: form.has('organizationName')
					? String(form.get('organizationName')).trim()
					: current.organizationName,
				primaryColor: read('primaryColor', current.primaryColor),
				surfaceColor: read('surfaceColor', current.surfaceColor),
				inkColor: read('inkColor', current.inkColor),
				actionColor,
				cornerStyle: read('cornerStyle', current.cornerStyle),
				bodyWeight: read('bodyWeight', current.bodyWeight),
				...assets,
				imprintUrl: readText('imprintUrl', current.imprintUrl),
				privacyUrl: readText('privacyUrl', current.privacyUrl),
				contactEmail: readText('contactEmail', current.contactEmail),
				securityContactEmail: readText('securityContactEmail', current.securityContactEmail),
				vulnerabilityPolicyUrl: readText('vulnerabilityPolicyUrl', current.vulnerabilityPolicyUrl),
				statusPageUrl: readText('statusPageUrl', current.statusPageUrl),
				homeTitle: readPerLocale(form, 'homeTitle', current.homeTitle),
				homeLead: readPerLocale(form, 'homeLead', current.homeLead)
			});
		} catch (cause) {
			await discard(written);
			// Not one of the theme's own rules (those are the issues below) but a
			// value the stored shape refuses outright. The page words it; a code
			// here used to be shown to the operator as the word "invalid".
			if (cause instanceof z.ZodError) return invalidFail(cause, 'organizationName');
			throw cause;
		}

		// A save always validates what was submitted, even when the stored value
		// already has issues: the warning does not block other edits, but it does
		// not let the same fault be saved again either. Every issue is returned so
		// the page can mark each field; `field` and `message` name the first.
		const issues = themeIssues(branding).map(issueView);
		if (issues.length > 0) {
			await discard(written);
			return fail<AdminActionFailure & { issues: typeof issues }>(400, { ...issues[0]!, issues });
		}

		let updatedAt: Date | null;
		try {
			updatedAt = await db.transaction(async (tx) => {
				const saved = await setBranding(tx, branding, { expectedUpdatedAt: expected });

				// A save that changed nothing is still written, because saving is how
				// security.txt is renewed (the page says so), but it is not an event: the
				// log read "changed the appearance settings, 0 changes" for every such
				// press, a record of something that did not happen.
				const changed = changedFields(branding, current);
				if (saved && (changed.length > 0 || logoReplaced)) {
					await recordEvent(tx, {
						action: 'settings.branding.updated',
						actor: { type: 'staff', id: locals.staff!.id },
						subjectType: 'setting',
						subjectId: 'branding',
						ip: clientIp(event) ?? undefined,
						meta: { changed, logoReplaced }
					});
				}
				return saved;
			});
		} catch (cause) {
			await discard(written);
			throw cause;
		}
		// Another tab saved, or removed a logo, since this form was loaded.
		if (updatedAt === null) {
			await discard(written);
			return stale();
		}

		// Only now that the setting points at the replacements.
		await discard(replaced);

		return { saved: true };
	},

	/**
	 * Removes one logo on its own, from a button beside it, without saving the
	 * rest of the form. Recorded as the save that removed it used to be, under
	 * the same action with the fields it cleared.
	 */
	removeLogo: async (event) => {
		const form = await readForm(event.request);
		const slot = z.enum(['logo', 'logoDark']).safeParse(form.get('variant'));
		if (!slot.success) return fail<AdminActionFailure>(400, { field: 'variant' });
		const expected = expectedVersion(form);
		if (expected === undefined) return stale();

		const db = getDb();
		const current = await getBranding(db);
		const fields = LOGO_SLOTS[slot.data];
		const storageKey = current[fields.key];

		// Already gone, from a double submit or a stale tab: nothing happened, so
		// nothing is recorded.
		if (storageKey === null) return { removed: slot.data };

		const branding: Branding = { ...current, [fields.key]: null, [fields.type]: null };
		// Not a save of the page, so security.txt is not renewed (the page says a
		// save renews it).
		const updatedAt = await recordedRemoval(event, branding, expected, {
			changed: changedFields(branding, current),
			logoReplaced: slot.data === 'logo'
		});
		if (updatedAt === null) return stale();
		// Only now that the setting no longer points at it.
		await discard([storageKey]);

		// What the page needs to stay true without reloading its own data, which
		// would drop the unsaved edits in the rest of the form: the new version,
		// which is also its last-saved line.
		return { removed: slot.data, updatedAt };
	},

	/**
	 * Removes one face of the typeface (`face`, its key), or every face
	 * (`all`), from a button beside it, without saving the rest of the form;
	 * recorded as a logo's removal is. Refused when what is left would have no
	 * face for the portal's body text.
	 */
	removeFont: async (event) => {
		const form = await readForm(event.request);
		const key = form.get('face');
		if (typeof key !== 'string' || key === '') {
			return fail<AdminActionFailure>(400, { field: 'face' });
		}
		const expected = expectedVersion(form);
		if (expected === undefined) return stale();

		const db = getDb();
		const current = await getBranding(db);
		const outcome = withoutFace(current, key);
		// Already gone, from a double submit or a stale tab: nothing happened.
		if (outcome === null) return { removedFace: key };
		if (!('removed' in outcome)) return fail<FontRefusal>(400, outcome);

		const branding: Branding = {
			...current,
			fontFaces: outcome.fontFaces,
			googleFont: outcome.googleFont
		};
		const updatedAt = await recordedRemoval(event, branding, expected, {
			changed: changedFields(branding, current)
		});
		if (updatedAt === null) return stale();
		await discard(outcome.removed.map((face) => face.storageKey));

		return { removedFace: key, updatedAt };
	}
};
