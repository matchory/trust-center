import type { Branding } from './branding';

/**
 * A year after the last save: RFC 9116 asks for an `Expires` under a year out,
 * and a deployment that is saved at least yearly keeps its security.txt fresh.
 * The settings page and the file both call this, so the date an operator is
 * shown is the date the file carries. A 29 February rolls to 1 March.
 *
 * Null before the first save, and for a value that is not a date: a contact
 * stored before `savedAt` existed has no honest expiry, so the file stays
 * unpublished until the operator re-saves the branding form.
 */
export function securityTxtExpiry(savedAt: string | null): Date | null {
	if (!savedAt) return null;
	const expires = new Date(savedAt);
	if (Number.isNaN(expires.getTime())) return null;
	expires.setUTCFullYear(expires.getUTCFullYear() + 1);
	return expires;
}

// The format is one field per line. The branding schema and the config already
// reject these values, but a forged second line here would be a forged field in
// a public security statement, so this does not lean on either.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * RFC 9116 file for the operator's security contact, or null when there is
 * nothing honest to publish: no contact, no usable expiry, an expiry already
 * past (the RFC says an expired file must not be used), or a value that would
 * break the line format.
 */
export function securityTxt(input: {
	branding: Branding;
	baseUrl: string;
	locales: string[];
	now: Date;
}): string | null {
	const { branding, baseUrl, locales, now } = input;
	const contact = branding.securityContactEmail;
	const policy = branding.vulnerabilityPolicyUrl;
	if (!contact) return null;
	if ([contact, policy ?? '', baseUrl, ...locales].some((value) => CONTROL.test(value)))
		return null;

	const expires = securityTxtExpiry(branding.savedAt);
	if (!expires || expires.getTime() <= now.getTime()) return null;

	const lines = [
		`Contact: mailto:${contact}`,
		...(policy ? [`Policy: ${policy}`] : []),
		`Preferred-Languages: ${locales.join(', ')}`,
		`Canonical: ${baseUrl.replace(/\/+$/, '')}/.well-known/security.txt`,
		`Expires: ${expires.toISOString().replace(/\.\d{3}Z$/, 'Z')}`
	];
	return `${lines.join('\n')}\n`;
}
