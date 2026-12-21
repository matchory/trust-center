import { describe, expect, it } from 'vitest';
import { classifyAddress, isPublicAddress, mappedIPv4 } from '../../src/lib/server/http/addresses';
import { resolveDestination } from '../../src/lib/server/egress/destination';

/**
 * One classifier for every request the server makes on someone's behalf: a
 * client's metadata document (OAuth) and an operator's webhook (egress). The
 * two had a copy each, and egress's lacked the ranges below.
 */
const DENIED: [string, string][] = [
	['the metadata endpoint through well-known NAT64', '64:ff9b::a9fe:a9fe'],
	['loopback through well-known NAT64', '64:ff9b::127.0.0.1'],
	['local-use NAT64, 64:ff9b:1::/48', '64:ff9b:1::a00:1'],
	['6to4, 2002::/16', '2002:a00:1::1'],
	['Teredo, 2001::/32', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
	['IPv4-compatible, ::/96', '::a00:1'],
	['IPv4-translated (SIIT) metadata endpoint, ::ffff:0:0:0/96', '::ffff:0:a9fe:a9fe'],
	['IETF protocol assignments, 192.0.0.0/24', '192.0.0.170'],
	['benchmarking, 198.18.0.0/15', '198.19.255.1'],
	['site-local, fec0::/10', 'fec0::1'],
	['discard-only, 100::/64', '100::1'],
	['hex-form IPv4-mapped metadata endpoint', '::ffff:a9fe:a9fe'],
	['expanded IPv4-mapped metadata endpoint', '0:0:0:0:0:ffff:a9fe:a9fe'],
	['6to4 relay anycast, 192.88.99.0/24', '192.88.99.1'],
	['documentation, 2001:db8::/32', '2001:db8::1'],
	['reserved, 240.0.0.0/4', '240.0.0.1'],
	['broadcast', '255.255.255.255'],
	['loopback', '127.0.0.1'],
	['IPv6 loopback', '::1'],
	['metadata endpoint', '169.254.169.254'],
	['link-local with a zone', 'fe80::1%eth0'],
	['not an address', 'example.com']
];

describe('classifyAddress', () => {
	it.each(DENIED)('denies %s', (_name, address) => {
		expect(classifyAddress(address)).toBe('denied');
		expect(isPublicAddress(address)).toBe(false);
	});

	it.each([
		['RFC 1918', '10.0.0.1'],
		['CGNAT', '100.100.100.200'],
		['ULA', 'fd00::1'],
		['hex-form IPv4-mapped RFC 1918', '::ffff:a00:1'],
		['RFC 1918 through well-known NAT64', '64:ff9b::a00:1']
	])('calls %s private', (_name, address) => {
		expect(classifyAddress(address)).toBe('private');
	});

	it('lets public addresses near those ranges through', () => {
		for (const address of [
			'8.8.8.8',
			'192.0.1.1',
			'192.88.100.1',
			'198.20.0.1',
			'2001:4860:4860::8888',
			'2003::1',
			'64:ff9c::1',
			'::ffff:93.184.216.34',
			// What an IPv6-only host behind DNS64 resolves an IPv4-only name to.
			'64:ff9b::5db8:d822',
			'64:ff9b::8.8.8.8'
		]) {
			expect(classifyAddress(address), address).toBe('public');
		}
	});
});

describe('mappedIPv4', () => {
	it('reads every spelling of a mapped address, and nothing else', () => {
		expect(mappedIPv4('::ffff:169.254.169.254')).toBe('169.254.169.254');
		expect(mappedIPv4('::FFFF:A9FE:A9FE')).toBe('169.254.169.254');
		expect(mappedIPv4('0:0:0:0:0:ffff:a9fe:a9fe')).toBe('169.254.169.254');
		expect(mappedIPv4('::a9fe:a9fe')).toBeNull();
		expect(mappedIPv4('169.254.169.254')).toBeNull();
		expect(mappedIPv4('2001:db8::ffff:a9fe:a9fe')).toBeNull();
	});
});

describe('egress', () => {
	// Denied is denied: an allowlist covering every address reaches none of them.
	it.each(DENIED.filter(([, address]) => address !== 'example.com'))(
		'refuses a name that resolves to %s, allowlisted or not',
		async (_name, address) => {
			const url = new URL('https://hooks.example.test/');
			const lookup = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
			const allow = [{ kind: 'host' as const, host: 'hooks.example.test', port: undefined }];
			await expect(resolveDestination(url, allow, lookup)).rejects.toMatchObject({
				reason: 'destination_denied'
			});
		}
	);
});

// An IPv6-only host behind DNS64 reaches every IPv4-only webhook through the
// well-known prefix: it is the IPv4 address that is judged, and allowlisted.
describe('egress through well-known NAT64', () => {
	const url = new URL('https://hooks.example.test/');
	const lookup = (address: string) => async () => [{ address, family: 6 }];

	it('reaches a public IPv4-only destination', async () => {
		await expect(resolveDestination(url, [], lookup('64:ff9b::5db8:d822'))).resolves.toMatchObject({
			address: '64:ff9b::5db8:d822',
			family: 6
		});
	});

	it('reaches a private one only where the allowlist names its IPv4 network', async () => {
		await expect(resolveDestination(url, [], lookup('64:ff9b::a00:5'))).rejects.toMatchObject({
			reason: 'destination_denied'
		});
		await expect(
			resolveDestination(url, [{ kind: 'cidr', cidr: '10.0.0.0/8' }], lookup('64:ff9b::a00:5'))
		).resolves.toMatchObject({ address: '64:ff9b::a00:5' });
	});
});
