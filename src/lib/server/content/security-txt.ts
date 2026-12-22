import type { Branding } from './branding';

export function securityTxtExpiry(savedAt: string | null): Date | null {
	if (!savedAt) return null;
	const expires = new Date(savedAt);
	if (Number.isNaN(expires.getTime())) return null;
	expires.setUTCFullYear(expires.getUTCFullYear() + 1);
	return expires;
}

// Checked again here: a line break would forge a field in the file.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** RFC 9116 forbids using an expired file, so none is served. */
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
