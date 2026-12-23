import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** Never digits, so no IPv4 address passes. */
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
export const DOMAIN_MAX = 253;

/** Does not refuse a public suffix of two labels (`co.uk`): that needs the public suffix list. */
export function parseDomain(value: string): string | null {
	const trimmed = value.trim().toLowerCase().replace(/\.$/, '');
	if (!trimmed || trimmed.length > DOMAIN_MAX) return null;
	if (isIP(trimmed) !== 0) return null;
	// `domainToASCII` stops at these and returns the host before them.
	if (/[\s/\\?#@:%[\]]/.test(trimmed)) return null;
	const ascii = domainToASCII(trimmed);
	if (!ascii || ascii.length > DOMAIN_MAX) return null;
	const labels = ascii.split('.');
	if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
	// `www.com` would make every `.com` site the same one in `sameSite`.
	if (labels[0] === 'www' && labels.length < 3) return null;
	return TOP_LEVEL.test(labels.at(-1)!) ? ascii : null;
}

/**
 * Never wider than the name typed: guessing the registrable domain from its last two labels
 * would let `acme.co.uk` reach any other `.co.uk` site.
 */
export function sameSite(host: string, domain: string): boolean {
	const rest = domain.replace(/^www\./, '');
	const base = rest.split('.').length >= 2 ? rest : domain;
	return host === base || host.endsWith(`.${base}`);
}
