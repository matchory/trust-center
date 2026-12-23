import { BlockList, isIP, isIPv6 } from 'node:net';

export function ipv6Groups(address: string): number[] {
	const bare = address.split('%')[0]!;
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

/** In every spelling: `::ffff:a9fe:a9fe` is the metadata endpoint too. */
export function mappedIPv4(address: string): string | null {
	if (!isIPv6(address.split('%')[0]!)) return null;
	const groups = ipv6Groups(address);
	if (!groups.slice(0, 5).every((group) => group === 0) || groups[5] !== 0xffff) return null;
	const [high, low] = [groups[6]!, groups[7]!];
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** Not local-use `64:ff9b:1::/48`: where its IPv4 address sits differs from network to network. */
export function nat64IPv4(address: string): string | null {
	if (!isIPv6(address.split('%')[0]!)) return null;
	const groups = ipv6Groups(address);
	const prefix = [0x64, 0xff9b, 0, 0, 0, 0];
	if (!prefix.every((group, at) => groups[at] === group)) return null;
	const [high, low] = [groups[6]!, groups[7]!];
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function embeddedIPv4(address: string): string | null {
	return mappedIPv4(address) ?? nat64IPv4(address);
}

function blockList(v4: [string, number][], v6: [string, number][]): BlockList {
	const list = new BlockList();
	for (const [network, prefix] of v4) list.addSubnet(network, prefix, 'ipv4');
	for (const [network, prefix] of v6) list.addSubnet(network, prefix, 'ipv6');
	return list;
}

// Holds the metadata service (169.254.169.254), and prefixes that carry an IPv4 address inside.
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

// 100.64/10 holds a tailnet's addresses and Alibaba Cloud's metadata service.
const PRIVATE = blockList(
	[
		['10.0.0.0', 8],
		['100.64.0.0', 10],
		['172.16.0.0', 12],
		['192.168.0.0', 16]
	],
	[['fc00::', 7]]
);

/** `denied` cannot be allowlisted; `private` needs an allowlist entry. */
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
