/**
 * A path in the console, safe to send a person back to after sign-in, or
 * null. Only `/{locale}/admin` and below, as a path and query on this origin:
 * the value arrives in a link anyone can craft, and a redirect off the site
 * after a successful sign-in would be a phishing tool. Parsed against a fixed
 * base and compared by origin as well as by pattern, so `//host`, a backslash
 * or a dot segment cannot leave either.
 */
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
	// The normalised path must be what was written: a dot segment that resolves
	// elsewhere is refused rather than followed.
	if (`${url.pathname}${url.search}` !== value) return null;
	return CONSOLE_PATH.test(url.pathname) ? value : null;
}
