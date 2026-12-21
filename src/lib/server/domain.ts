import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

/** A DNS label: letters, digits and inner hyphens, at most 63 long. */
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** A top-level domain is letters, or an IDN's punycode: never digits, so no IPv4 address passes. */
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
export const DOMAIN_MAX = 253;

/**
 * A vendor's domain as a hostname in ASCII, or null when it is none: a URL,
 * an IP literal, a single label (`localhost`), `www.` before a single label,
 * or anything a DNS name cannot be. An internationalised name comes back as
 * its punycode, which is what is stored and looked up.
 *
 * What it cannot refuse without the public suffix list, which this server
 * does not carry: a public suffix of two labels typed as the domain (`co.uk`,
 * `com.au`). The logo lookup then treats every site under it as that site's;
 * it still asks only public addresses, for a few small images, at a rate
 * per person, so the cost of the mistake is a wrong logo, which the person
 * sees before saving.
 */
export function parseDomain(value: string): string | null {
	const trimmed = value.trim().toLowerCase().replace(/\.$/, '');
	if (!trimmed || trimmed.length > DOMAIN_MAX) return null;
	if (isIP(trimmed) !== 0) return null;
	// What would make it a URL or an address rather than a name: the URL parser
	// under `domainToASCII` stops at these and hands back the host before them.
	if (/[\s/\\?#@:%[\]]/.test(trimmed)) return null;
	const ascii = domainToASCII(trimmed);
	if (!ascii || ascii.length > DOMAIN_MAX) return null;
	const labels = ascii.split('.');
	if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
	// `www.` names no site of its own: `www.com` would make every `.com` site
	// the same one (`sameSite`).
	if (labels[0] === 'www' && labels.length < 3) return null;
	return TOP_LEVEL.test(labels.at(-1)!) ? ascii : null;
}

/**
 * Whether `host` belongs to the site of `domain`: the domain itself or one of
 * its subdomains, with a leading `www.` of the domain set aside, so
 * `www.acme.example` reaches `acme.example` and `cdn.acme.example`. The `www.`
 * is set aside only when two labels remain: `www.example` would otherwise
 * become the whole of `.example`.
 *
 * Narrower than "the same registrable domain", and on purpose: that needs the
 * public suffix list, which this server does not carry, and a guess at it
 * (the last two labels) would let `acme.co.uk` send the fetch on to any other
 * `.co.uk` site. This never leaves the name the person typed.
 */
export function sameSite(host: string, domain: string): boolean {
	const rest = domain.replace(/^www\./, '');
	const base = rest.split('.').length >= 2 ? rest : domain;
	return host === base || host.endsWith(`.${base}`);
}
