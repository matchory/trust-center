import { describe, expect, it } from 'vitest';
import { limiterAddress } from '../../src/lib/server/http/client-ip';

describe('limiterAddress', () => {
	it('keeps an IPv4 address as it is', () => {
		expect(limiterAddress('203.0.113.7')).toBe('203.0.113.7');
	});

	it('reduces an IPv6 address to its /64, however it is written', () => {
		expect(limiterAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
		expect(limiterAddress('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
		expect(limiterAddress('2001:db8:1:2:3:4:5:6%eth0')).toBe('2001:db8:1:2::/64');
		expect(limiterAddress('2001:db8::1')).toBe('2001:db8:0:0::/64');
		expect(limiterAddress('::1')).toBe('0:0:0:0::/64');
	});

	it('tells neighbouring /64s apart', () => {
		expect(limiterAddress('2001:db8:1:3::1')).not.toBe(limiterAddress('2001:db8:1:2::1'));
	});

	// A dual-stack socket reports an IPv4 peer this way. Reduced to a /64, every
	// IPv4 visitor would share one bucket.
	it('reads an IPv4-mapped address as the IPv4 address it carries', () => {
		expect(limiterAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
		expect(limiterAddress('::ffff:cb00:7107')).toBe('203.0.113.7');
		expect(limiterAddress('0:0:0:0:0:ffff:203.0.113.8')).toBe('203.0.113.8');
	});

	it('keeps whatever is not an address, so it still gets a bucket', () => {
		expect(limiterAddress('unknown')).toBe('unknown');
	});

	// A misconfigured ADDRESS_HEADER leaves every client without one: they
	// share a bucket rather than skipping the check.
	it('gives a missing address one shared bucket', () => {
		expect(limiterAddress(null)).toBe('unknown');
	});
});
