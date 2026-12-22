import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { invalidFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import {
	getBranding,
	getVersionedBranding,
	pageBranding,
	pageTypeface,
	parseBranding,
	setBranding,
	type Branding,
	type BrandingWrite
} from '#lib/server/content/branding.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { securityTxtExpiry } from '#lib/server/content/security-txt.ts';
import { themeIssues, type ThemeIssue } from '#lib/server/content/theme.ts';
import { googleFontList } from '#lib/server/content/google-fonts.ts';
import {
	applyThemeAssets,
	discard,
	withoutFace,
	type FontRefusal
} from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm, toLf } from '#lib/server/http/read-form.ts';
import { themeIssueMessage } from '#lib/theme-issue-message.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

const issueView = (issue: ThemeIssue) => ({
	field: issue.field,
	message: themeIssueMessage(issue.reason)
});

export const load: PageServerLoad = async () => {
	const { branding, updatedAt } = await getVersionedBranding(getDb());

	return {
		branding: { ...pageBranding(branding), ...pageTypeface(branding) },
		locales: getConfig().locales,
		updatedAt,
		securityExpires: securityTxtExpiry(branding.savedAt),
		issues: themeIssues(branding).map(issueView),
		maxUploadBytes: getConfig().maxUploadBytes,
		// Not awaited: a cold list is a slow fetch from Google.
		googleFontsEnabled: getConfig().googleFonts.enabled,
		googleFonts: googleFontList().then((list) => ({
			live: list.live,
			families: list.families.map(({ family, category }) => ({ family, category }))
		}))
	};
};

const optionalText = (value: FormDataEntryValue | null): string | null =>
	String(value ?? '').trim() || null;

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

// A text stored as CRLF comes back from the form as LF.
const comparable = (value: unknown) =>
	JSON.stringify(value, (_key, inner) => (typeof inner === 'string' ? toLf(inner) : inner));

/** Names only: `contactEmail` is personal data. A cleared field is missing from `after`. */
const changedFields = (after: Branding, before: Branding) =>
	([...new Set([...Object.keys(after), ...Object.keys(before)])] as (keyof Branding)[]).filter(
		(key) => key !== 'savedAt' && comparable(after[key]) !== comparable(before[key])
	);

/** Null is "no row yet"; undefined, for a missing or malformed field, is read as stale. */
function expectedVersion(form: FormData): Date | null | undefined {
	const value = form.get('version');
	if (typeof value !== 'string') return undefined;
	if (value === '') return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

const stale = () => fail<AdminActionFailure>(409, { field: 'version', message: 'stale' });

/** Null when stale. A save that changes nothing still renews security.txt, but is no event. */
const recordedChange = (
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	branding: Branding,
	current: Branding,
	{ logoReplaced, ...version }: BrandingWrite & { logoReplaced?: boolean }
) =>
	getDb().transaction(async (tx) => {
		const updatedAt = await setBranding(tx, branding, version);
		const changed = changedFields(branding, current);
		if (updatedAt && (changed.length > 0 || logoReplaced)) {
			await recordEvent(tx, {
				action: 'settings.branding.updated',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'setting',
				subjectId: 'branding',
				ip: clientIp(event) ?? undefined,
				meta: { changed, logoReplaced }
			});
		}
		return updatedAt;
	});

const LOGO_SLOTS = {
	logo: { key: 'logoStorageKey', type: 'logoContentType' },
	logoDark: { key: 'darkLogoStorageKey', type: 'darkLogoContentType' }
} as const;

export const actions: Actions = {
	// Named, not `default`: SvelteKit refuses a default action beside named ones.
	save: async (event) => {
		const form = await readForm(event.request);
		const expected = expectedVersion(form);
		if (expected === undefined) return stale();
		const current = await getBranding(getDb());

		const read = (name: string, carried: unknown) => (form.has(name) ? form.get(name) : carried);
		const readText = (name: string, carried: string | null) =>
			form.has(name) ? optionalText(form.get(name)) : carried;

		const outcome = await applyThemeAssets(form, current);
		if (!outcome.ok) return outcome.failure;
		const { assets, written, replaced, logoReplaced } = outcome;

		// A disabled colour input posts nothing, so only the checkbox can say "none".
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
			if (cause instanceof z.ZodError) return invalidFail(cause, 'organizationName');
			throw cause;
		}

		const issues = themeIssues(branding).map(issueView);
		if (issues.length > 0) {
			await discard(written);
			return fail<AdminActionFailure & { issues: typeof issues }>(400, { ...issues[0]!, issues });
		}

		let updatedAt: Date | null;
		try {
			updatedAt = await recordedChange(event, branding, current, {
				expectedUpdatedAt: expected,
				logoReplaced
			});
		} catch (cause) {
			await discard(written);
			throw cause;
		}
		if (updatedAt === null) {
			await discard(written);
			return stale();
		}

		// Only now that the setting points at the replacements.
		await discard(replaced);

		return { saved: true };
	},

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

		if (storageKey === null) return { removed: slot.data };

		const branding: Branding = { ...current, [fields.key]: null, [fields.type]: null };
		const updatedAt = await recordedChange(event, branding, current, {
			expectedUpdatedAt: expected,
			renew: false,
			logoReplaced: slot.data === 'logo'
		});
		if (updatedAt === null) return stale();
		await discard([storageKey]);

		return { removed: slot.data, updatedAt };
	},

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
		if (outcome === null) return { removedFace: key };
		if (!('removed' in outcome)) return fail<FontRefusal>(400, outcome);

		const branding: Branding = {
			...current,
			fontFaces: outcome.fontFaces,
			googleFont: outcome.googleFont
		};
		const updatedAt = await recordedChange(event, branding, current, {
			expectedUpdatedAt: expected,
			renew: false
		});
		if (updatedAt === null) return stale();
		await discard(outcome.removed.map((face) => face.storageKey));

		return { removedFace: key, updatedAt };
	}
};
