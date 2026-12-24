import { localizePath } from '#lib/i18n/locale.ts';

/** The value arrives in a link anyone can craft. */
const CONSOLE_PATH = /^\/[a-z]{2}(?:-[a-zA-Z0-9]+)?\/admin(?:\/|$)/;

export function safeReturnPath(value: string | null): string | null {
	if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
		return null;
	}
	if (value.includes('#')) return null;

	let url: URL;
	try {
		url = new URL(value, 'https://return.invalid');
	} catch {
		return null;
	}
	if (url.origin !== 'https://return.invalid') return null;
	// A dot segment that resolves elsewhere is refused rather than followed.
	if (`${url.pathname}${url.search}` !== value) return null;
	return CONSOLE_PATH.test(url.pathname) ? value : null;
}

export function consolePath(returnTo: string | null, locale: string): string {
	return returnTo ?? localizePath('/admin', locale);
}
