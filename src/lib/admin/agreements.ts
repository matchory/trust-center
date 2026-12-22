import { languageName } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { nameOf } from './names';

export function blockedAgreementSentence(
	blocked: { slug: string; names: Record<string, string>; locales: readonly string[] },
	locale: string,
	defaultLocale: string
): string {
	const languages = blocked.locales.map((entry) => languageName(entry, locale)).join(', ');
	return m.admin_grant_blocked({
		name: nameOf(blocked.names, locale, defaultLocale) ?? blocked.slug,
		locales: languages ? ` (${m.admin_agreement_blocked_locales({ locales: languages })})` : ''
	});
}
