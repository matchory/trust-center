import { isIPv6 } from 'node:net';
import { error, type RequestEvent } from '@sveltejs/kit';
import type { Origin, StaffAct } from '../audit';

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

/** The request's `Origin`, for a write that records its own event. */
export function requestOrigin(event: Pick<RequestEvent, 'getClientAddress' | 'request'>): Origin {
	return {
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined
	};
}

/**
 * The signed-in staff member and the request's `Origin`. The console layout and
 * the hook have already refused a request with no staff session, so a missing
 * one here is a route reached some other way, and refused.
 */
export function staffAct(
	event: Pick<RequestEvent, 'getClientAddress' | 'request' | 'locals'>
): StaffAct {
	const staff = event.locals.staff;
	if (!staff) error(403, 'Forbidden');
	return { staffId: staff.id, ...requestOrigin(event) };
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

	// A dotted tail is the last two groups written as IPv4.
	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
	const hex = dotted
		? address.slice(0, dotted.index) +
			[0, 2]
				.map((at) => ((Number(dotted[at + 1]) << 8) | Number(dotted[at + 2])).toString(16))
				.join(':')
		: address;

	const [head = '', tail] = hex.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const fill = tail === undefined ? 0 : 8 - left.length - right.length;
	const groups = [...left, ...Array<string>(fill).fill('0'), ...right].map((group) =>
		parseInt(group, 16)
	);

	if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
		const [high, low] = [groups[6]!, groups[7]!];
		return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
	}

	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(':')}::/64`;
}
