import { BlockList, isIP, isIPv6 } from 'node:net';

/**
 * The eight 16-bit groups of an IPv6 address, in any spelling: `::`
 * shorthand, upper or lower case, and a dotted IPv4 tail. A zone (`%eth0`) is
 * dropped.
 */
export function ipv6Groups(address: string): number[] {
	const bare = address.split('%')[0]!;
	// A dotted tail is the last two groups written as IPv4.
	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(bare);
	const hex = dotted
		? bare.slice(0, dotted.index) +
			[0, 2]
				.map((at) => ((Number(dotted[at + 1]) << 8) | Number(dotted[at + 2])).toString(16))
				.join(':')
		: bare;

	const [head = '', tail] = hex.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const fill = tail === undefined ? 0 : 8 - left.length - right.length;
	return [...left, ...Array<string>(fill).fill('0'), ...right].map((group) => parseInt(group, 16));
}

/**
 * The IPv4 address an IPv4-mapped IPv6 address carries (`::ffff:10.0.0.1`,
 * `::ffff:a00:1`, `0:0:0:0:0:ffff:10.0.0.1`), or null for any other address.
 * Every spelling, because a check that unwraps only the dotted one reads the
 * hex one as an ordinary IPv6 address and passes it.
 */
export function mappedIPv4(address: string): string | null {
	if (!isIPv6(address.split('%')[0]!)) return null;
	const groups = ipv6Groups(address);
	if (!groups.slice(0, 5).every((group) => group === 0) || groups[5] !== 0xffff) return null;
	const [high, low] = [groups[6]!, groups[7]!];
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/**
 * The IPv4 address an address on the well-known NAT64 prefix carries
 * (`64:ff9b::/96`, RFC 6052: the last 32 bits), or null for any other address.
 * An IPv6-only host behind DNS64 reaches every IPv4-only destination through
 * it, so it is classified as that destination rather than refused outright.
 * The local-use prefix `64:ff9b:1::/48` is not unwrapped: where its IPv4
 * address sits depends on the length each network chose (RFC 6052 §2.2), so it
 * cannot be read from the address alone, and it stays denied.
 */
export function nat64IPv4(address: string): string | null {
	if (!isIPv6(address.split('%')[0]!)) return null;
	const groups = ipv6Groups(address);
	const prefix = [0x64, 0xff9b, 0, 0, 0, 0];
	if (!prefix.every((group, at) => groups[at] === group)) return null;
	const [high, low] = [groups[6]!, groups[7]!];
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** The IPv4 address an IPv6 address stands for, mapped or translated, or null. */
export function embeddedIPv4(address: string): string | null {
	return mappedIPv4(address) ?? nat64IPv4(address);
}

function blockList(v4: [string, number][], v6: [string, number][]): BlockList {
	const list = new BlockList();
	for (const [network, prefix] of v4) list.addSubnet(network, prefix, 'ipv4');
	for (const [network, prefix] of v6) list.addSubnet(network, prefix, 'ipv6');
	return list;
}

/**
 * What no server-side request may reach, whoever configured it: loopback,
 * link-local (the cloud metadata service is 169.254.169.254), unspecified,
 * multicast, broadcast and the reserved, benchmarking and documentation
 * blocks. The IPv6 tunnelling and translation prefixes (IPv4-compatible,
 * IPv4-translated for SIIT, local-use NAT64, 6to4, Teredo) each carry an IPv4
 * address inside, which may be a private one, and nothing that needs them is a
 * destination this server has any business with; well-known NAT64 is unwrapped
 * instead (`nat64IPv4`). `100::/64` is the discard prefix and `fec0::/10` the
 * deprecated site-local space. `198.18.0.0/15` is for benchmarking, and a DNS
 * proxy that answers with fake addresses from it is not a supported setup.
 */
const DENIED = blockList(
	[
		['0.0.0.0', 8],
		['127.0.0.0', 8],
		['169.254.0.0', 16],
		['192.0.0.0', 24],
		['192.0.2.0', 24],
		['192.88.99.0', 24],
		['198.18.0.0', 15],
		['198.51.100.0', 24],
		['203.0.113.0', 24],
		['224.0.0.0', 4],
		['240.0.0.0', 4]
	],
	[
		['::', 96],
		['::ffff:0:0:0', 96],
		['64:ff9b:1::', 48],
		['100::', 64],
		['2001::', 32],
		['2001:db8::', 32],
		['2002::', 16],
		['fe80::', 10],
		['fec0::', 10],
		['ff00::', 8]
	]
);

/**
 * The networks an operator's own services live on. CGNAT is here because
 * Alibaba Cloud's metadata service is at 100.100.100.200, and because a
 * tailnet hands out its addresses from it.
 */
const PRIVATE = blockList(
	[
		['10.0.0.0', 8],
		['100.64.0.0', 10],
		['172.16.0.0', 12],
		['192.168.0.0', 16]
	],
	[['fc00::', 7]]
);

/**
 * The one classifier for every request this server makes on someone's
 * behalf. `denied` is never reachable; `private` is reachable only where a
 * caller adds its own allowance (egress's allowlist); `public` is the rest.
 * Anything that is not an IP address is `denied`.
 *
 * An IPv4-mapped address, and one on the well-known NAT64 prefix, is
 * classified as the IPv4 address it carries, in whichever spelling it
 * arrives: `::ffff:a9fe:a9fe` and `64:ff9b::a9fe:a9fe` are the metadata
 * endpoint.
 */
export function classifyAddress(address: string): 'denied' | 'private' | 'public' {
	const bare = address.split('%')[0]!;
	const v4 = embeddedIPv4(bare) ?? bare;
	const family = isIP(v4);
	if (family === 0) return 'denied';
	const type = family === 4 ? 'ipv4' : 'ipv6';
	if (DENIED.check(v4, type)) return 'denied';
	if (PRIVATE.check(v4, type)) return 'private';
	return 'public';
}

export function isPublicAddress(address: string): boolean {
	return classifyAddress(address) === 'public';
}
