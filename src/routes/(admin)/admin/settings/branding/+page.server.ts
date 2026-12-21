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
import { applyThemeAssets, discard } from '#lib/server/content/theme-assets.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { setting } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { themeIssueMessage } from '#lib/theme-issue-message.ts';
import type { Actions, PageServerLoad } from './$types';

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

	// A7's last-saved line. Null before anything was ever saved, which is a real
	// state on a fresh deployment and reads as "never" rather than as an epoch.
	// Issues of the *stored* value: a theme saved before these rules existed
	// keeps rendering, and the page warns until it is corrected.
	return {
		branding: pageBranding(branding),
		locales: getConfig().locales,
		updatedAt: row[0]?.updatedAt ?? null,
		issues: themeIssues(branding).map(issueView),
		securityExpires: securityTxtExpiry(branding.savedAt)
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

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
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

		try {
			await setBranding(db, branding);
		} catch (cause) {
			await discard(written);
			throw cause;
		}

		// Only now that the setting points at the replacements.
		await discard(replaced);

		// Field names only, never values: contactEmail is personal data, and an
		// audit row can never be corrected once written. `savedAt` moves on every
		// save and is not a change an operator made.
		const changed = (Object.keys(branding) as (keyof Branding)[]).filter(
			(key) => key !== 'savedAt' && JSON.stringify(branding[key]) !== JSON.stringify(current[key])
		);

		await recordEvent(db, {
			action: 'settings.branding.updated',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'setting',
			subjectId: 'branding',
			ip: clientIp(event) ?? undefined,
			meta: { changed, logoReplaced }
		});

		return { saved: true };
	}
};
