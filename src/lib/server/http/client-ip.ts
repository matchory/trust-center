import { isIPv6 } from 'node:net';
import type { RequestEvent } from '@sveltejs/kit';

/** `getClientAddress()` throws on a misconfigured ADDRESS_HEADER, which would fail every download. */
export function clientIp(event: Pick<RequestEvent, 'getClientAddress'>): string | null {
	try {
		return event.getClientAddress();
	} catch {
		return null;
	}
}

/**
 * IPv6 is cut to its /64, which one subscriber holds whole; an IPv4-mapped address is read as IPv4,
 * or every IPv4 visitor would share one bucket.
 */
export function limiterAddress(ip: string | null): string {
	if (ip === null) return 'unknown';
	const address = ip.split('%')[0]!;
	if (!isIPv6(address)) return ip;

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
