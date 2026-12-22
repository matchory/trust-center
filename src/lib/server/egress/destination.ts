import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, isIPv4 } from 'node:net';

export type AllowEntry =
	{ kind: 'host'; host: string; port: number | undefined } | { kind: 'cidr'; cidr: string };

export type PinnedAddress = { address: string; family: 4 | 6; port: number };
export type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;

export class EgressDestinationRejected extends Error {
	constructor(
		message: string,
		readonly reason: 'url' | 'destination_denied'
	) {
		super(message);
		this.name = 'EgressDestinationRejected';
	}
}

/** An out-of-range prefix would make `inCidr`'s mask match every address. */
function validateCidr(cidr: string): void {
	const [base, bitsRaw] = cidr.split('/');
	const bits =
		base !== undefined && bitsRaw !== undefined && /^\d+$/.test(bitsRaw)
			? Number(bitsRaw)
			: undefined;
	const max = base !== undefined && isIPv4(base) ? 32 : 128;

	if (bits === undefined || bits > max) {
		throw new EgressDestinationRejected(`${cidr} is not a valid CIDR`, 'url');
	}
}

export function parseAllowList(raw: string | undefined): AllowEntry[] {
	if (!raw) return [];

	return raw
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0)
		.map((entry): AllowEntry => {
			if (entry.includes('/')) {
				validateCidr(entry);
				return { kind: 'cidr', cidr: entry };
			}

			const colon = entry.lastIndexOf(':');
			if (colon > 0 && /^\d+$/.test(entry.slice(colon + 1)) && !isIP(entry)) {
				return {
					kind: 'host',
					host: entry.slice(0, colon).toLowerCase(),
					port: Number(entry.slice(colon + 1))
				};
			}

			return { kind: 'host', host: entry.toLowerCase(), port: undefined };
		});
}

function ipv4ToInt(address: string): bigint {
	return address
		.split('.')
		.reduce((accumulator, octet) => (accumulator << 8n) + BigInt(Number(octet)), 0n);
}

function ipv6ToInt(address: string): bigint {
	const [head, tail] = address.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];

	return groups.reduce(
		(accumulator, group) => (accumulator << 16n) + BigInt(parseInt(group || '0', 16)),
		0n
	);
}

/** `::ffff:169.254.169.254` is the metadata endpoint too, so compare the IPv4 form. */
function unmap(address: string): string {
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
	return mapped ? mapped[1]! : address;
}

const DENIED_RANGES = [
	'127.0.0.0/8',
	// Holds the cloud metadata endpoint, 169.254.169.254.
	'169.254.0.0/16',
	'0.0.0.0/8',
	'224.0.0.0/4',
	'255.255.255.255/32',
	'::/128',
	'::1/128',
	'fe80::/10',
	'ff00::/8'
];

const PRIVATE_RANGES = [
	'10.0.0.0/8',
	'172.16.0.0/12',
	'192.168.0.0/16',
	// CGNAT holds Alibaba Cloud's metadata service, 100.100.100.200.
	'100.64.0.0/10',
	'fc00::/7'
];

/** `denied` cannot be allowlisted; `private` needs an allowlist entry. */
export function classifyAddress(address: string): 'denied' | 'private' | 'public' {
	const normalised = unmap(address).toLowerCase();

	if (DENIED_RANGES.some((cidr) => inCidr(normalised, cidr))) return 'denied';
	if (PRIVATE_RANGES.some((cidr) => inCidr(normalised, cidr))) return 'private';

	return 'public';
}

function portOf(url: URL): number {
	return url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
}

const HOSTNAME =
	/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function validateEndpointUrl(raw: string, allow: readonly AllowEntry[] = []): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new EgressDestinationRejected('not a URL', 'url');
	}

	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new EgressDestinationRejected(`scheme ${url.protocol} is not permitted`, 'url');
	}
	if (url.username !== '' || url.password !== '') {
		throw new EgressDestinationRejected('a URL with userinfo carries a credential', 'url');
	}

	const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
	if (hostname.startsWith('[')) {
		throw new EgressDestinationRejected('an IPv6 literal destination is not permitted', 'url');
	}
	if (!HOSTNAME.test(hostname) && !isIPv4(hostname)) {
		throw new EgressDestinationRejected(`${url.hostname} is not a canonical host`, 'url');
	}
	// The URL parser rewrites `2130706433` or `0177.0.0.1` to dotted IPv4, so the host as typed must
	// already have been canonical.
	if (isIPv4(hostname)) {
		const rawHost = (
			/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^:/?#]*)/i.exec(raw)?.[1] ?? ''
		).replace(/\.$/, '');
		if (!isIPv4(rawHost)) {
			throw new EgressDestinationRejected(`${raw} is not a canonical host`, 'url');
		}
	}
	url.hostname = hostname;

	const port = portOf(url);
	const allowedPort =
		port === 80 ||
		port === 443 ||
		allow.some((entry) => entry.kind === 'host' && entry.port === port);
	if (!allowedPort) {
		throw new EgressDestinationRejected(`port ${port} is not permitted`, 'url');
	}

	return url;
}

/** The caller must connect to the returned address, not resolve again, or DNS rebinding is open. */
export async function resolveDestination(
	url: URL,
	allow: readonly AllowEntry[],
	lookup: LookupAll = (host) => dnsLookup(host, { all: true })
): Promise<PinnedAddress> {
	const port = portOf(url);

	let resolved: { address: string; family: number }[];
	try {
		resolved = await lookup(url.hostname);
	} catch {
		throw new EgressDestinationRejected(`${url.hostname} did not resolve`, 'destination_denied');
	}

	if (resolved.length === 0) {
		throw new EgressDestinationRejected(
			`${url.hostname} resolved to nothing`,
			'destination_denied'
		);
	}

	const permitsHost = allow.some(
		(entry) =>
			entry.kind === 'host' &&
			entry.host === url.hostname &&
			(entry.port === undefined || entry.port === port)
	);

	for (const candidate of resolved) {
		const classification = classifyAddress(candidate.address);

		// Every address is checked: one public and one denied address is a rebinding attempt.
		if (classification === 'denied') {
			throw new EgressDestinationRejected(
				'the destination resolves into denied address space',
				'destination_denied'
			);
		}

		if (classification === 'private') {
			const permitted =
				permitsHost ||
				allow.some((entry) => entry.kind === 'cidr' && inCidr(candidate.address, entry.cidr));
			if (!permitted) {
				throw new EgressDestinationRejected(
					'the destination resolves into private address space and is not allowlisted',
					'destination_denied'
				);
			}
		}

		if (url.protocol === 'http:' && classification === 'public') {
			throw new EgressDestinationRejected('http is permitted only inside the allowlist', 'url');
		}
	}

	const first = resolved[0]!;
	return { address: first.address, family: first.family === 6 ? 6 : 4, port };
}

function inCidr(address: string, cidr: string): boolean {
	const [base, bitsRaw] = cidr.split('/');
	if (!base || !bitsRaw || !/^\d+$/.test(bitsRaw)) return false;

	const normalised = unmap(address);
	const bits = Number(bitsRaw);

	if (isIPv4(normalised) && isIPv4(base)) {
		if (bits > 32) return false;
		const mask = (1n << 32n) - (1n << (32n - BigInt(bits)));
		return (ipv4ToInt(normalised) & mask) === (ipv4ToInt(base) & mask);
	}
	if (!isIPv4(normalised) && !isIPv4(base)) {
		if (bits > 128) return false;
		const mask = (1n << 128n) - (1n << (128n - BigInt(bits)));
		return (ipv6ToInt(normalised) & mask) === (ipv6ToInt(base) & mask);
	}

	return false;
}
