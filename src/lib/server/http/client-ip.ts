import { isIPv6 } from 'node:net';
import { error, type RequestEvent } from '@sveltejs/kit';
import type { Origin, StaffAct } from '../audit';
import { ipv6Groups, mappedIPv4 } from './addresses';

/** `getClientAddress()` throws on a misconfigured ADDRESS_HEADER, which would fail every download. */
export function clientIp(event: Pick<RequestEvent, 'getClientAddress'>): string | null {
	try {
		return event.getClientAddress();
	} catch {
		return null;
	}
}

export function requestOrigin(event: Pick<RequestEvent, 'getClientAddress' | 'request'>): Origin {
	return {
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined
	};
}

export function staffAct(
	event: Pick<RequestEvent, 'getClientAddress' | 'request' | 'locals'>
): StaffAct {
	const staff = event.locals.staff;
	if (!staff) error(403, 'Forbidden');
	return { staffId: staff.id, ...requestOrigin(event) };
}

/**
 * IPv6 is cut to its /64, which one subscriber holds whole; an IPv4-mapped address is read as IPv4,
 * or every IPv4 visitor would share one bucket.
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
