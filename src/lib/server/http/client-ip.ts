import { isIPv6 } from 'node:net';
import type { RequestEvent } from '@sveltejs/kit';
import { ipv6Groups, mappedIPv4 } from './addresses';

/**
 * `getClientAddress()` throws when adapter-node cannot determine an address —
 * a misconfigured ADDRESS_HEADER is enough. An audit event with a null ip is a
 * lost attribution; a thrown one is a lost mutation, and on the public download
 * path a 500 for every visitor. `audit_event.ip` is nullable by spec §10, which
 * requires the purge to set it to NULL, so null is already a value the column
 * and every reader accept.
 */
export function clientIp(event: Pick<RequestEvent, 'getClientAddress'>): string | null {
	try {
		return event.getClientAddress();
	} catch {
		return null;
	}
}

/**
 * The address a limiter counts for a client: an IPv4 address as it is, an IPv6
 * address reduced to its /64. A /64 is what one subscriber is handed, so the
 * exact address gives one person 2^64 buckets.
 *
 * An IPv4-mapped address (`::ffff:203.0.113.7`, what a dual-stack socket
 * reports for an IPv4 peer) is read as the IPv4 address it carries: reduced to
 * a /64 like the rest, every IPv4 visitor would share a single bucket.
 *
 * Every limiter keyed on the client address takes its identifier from here,
 * and none keyed on anything else does: applied inside `rateLimitKey`, an
 * email, a token, a grant or a staff id would be read as an address. A missing
 * address shares one bucket rather than skipping the check.
 */
export function limiterAddress(ip: string | null): string {
	if (ip === null) return 'unknown';
	const address = ip.split('%')[0]!;
	if (!isIPv6(address)) return ip;

	const mapped = mappedIPv4(address);
	if (mapped !== null) return mapped;

	const groups = ipv6Groups(address);
	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(':')}::/64`;
}
