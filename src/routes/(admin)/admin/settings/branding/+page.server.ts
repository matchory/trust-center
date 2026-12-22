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
import { readForm, toLf } from '#lib/server/http/read-form.ts';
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

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await readForm(request);
		const db = getDb();
		const current = await getBranding(db);

		const read = (name: string, carried: unknown) => (form.has(name) ? form.get(name) : carried);
		const readText = (name: string, carried: string | null) =>
			form.has(name) ? optionalText(form.get(name)) : carried;

		const outcome = await applyThemeAssets(form, current);
		if (!outcome.ok) return outcome.failure;
		const { assets, written, replaced, logoReplaced } = outcome;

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

		try {
			await setBranding(db, branding);
		} catch (cause) {
			await discard(written);
			throw cause;
		}

		// Only now that the setting points at the replacements.
		await discard(replaced);

		// Field names, never values: `contactEmail` is personal data.
		const changed = (Object.keys(branding) as (keyof Branding)[]).filter(
			(key) => key !== 'savedAt' && comparable(branding[key]) !== comparable(current[key])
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
