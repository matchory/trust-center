import { describe, expect, it } from 'vitest';
import { socketReason } from '../../src/lib/server/auditsink/syslog';

describe('socketReason', () => {
	it('maps a socket timeout to timeout, not network', () => {
		expect(socketReason(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })).reason).toBe(
			'timeout'
		);
	});

	it('maps a TLS failure to tls', () => {
		expect(
			socketReason(
				Object.assign(new Error('x'), { code: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED' })
			).reason
		).toBe('tls');
		expect(
			socketReason(Object.assign(new Error('x'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })).reason
		).toBe('tls');
	});

	it('falls back to network for a bare socket error', () => {
		expect(socketReason(Object.assign(new Error('x'), { code: 'ECONNRESET' })).reason).toBe(
			'network'
		);
		expect(socketReason(new Error('socket hang up')).reason).toBe('network');
	});

	it('carries nothing from the cause into the reason', () => {
		// `last_error` is never deleted, so a receiver's message must not reach it.
		const reason = socketReason(new Error('connect to siem.internal 10.0.0.7 failed'));

		expect(reason.message).toBe('network');
		expect(JSON.stringify(reason)).not.toContain('siem.internal');
	});
});
