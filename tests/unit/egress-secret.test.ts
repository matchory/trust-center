import { describe, expect, it } from 'vitest';
import {
	canaryValue,
	displaySecret,
	endpointSecret,
	signMessage,
	webhookHeaders
} from '../../src/lib/server/egress/secret';

const ROOT = 'x'.repeat(32);
const ID = '3f4a9c2e-0000-4000-8000-000000000001';

describe('endpointSecret', () => {
	it('is deterministic for a given id and version', () => {
		expect(endpointSecret(ROOT, ID, 1).toString('hex')).toBe(
			endpointSecret(ROOT, ID, 1).toString('hex')
		);
	});

	it('changes when the version is bumped', () => {
		expect(endpointSecret(ROOT, ID, 2).toString('hex')).not.toBe(
			endpointSecret(ROOT, ID, 1).toString('hex')
		);
	});

	it('changes with the endpoint id', () => {
		const other = '3f4a9c2e-0000-4000-8000-000000000002';
		expect(endpointSecret(ROOT, other, 1).toString('hex')).not.toBe(
			endpointSecret(ROOT, ID, 1).toString('hex')
		);
	});

	it('changes when the root key rotates', () => {
		expect(endpointSecret('y'.repeat(32), ID, 1).toString('hex')).not.toBe(
			endpointSecret(ROOT, ID, 1).toString('hex')
		);
	});
});

describe('signMessage', () => {
	it('matches the example of the Standard Webhooks specification', () => {
		const secret = Buffer.from('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'base64');

		expect(
			signMessage(secret, 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}')
		).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
	});
});

describe('displaySecret', () => {
	it('is the base64 of the key behind the whsec_ prefix', () => {
		const secret = endpointSecret(ROOT, ID, 1);
		expect(displaySecret(secret)).toBe(`whsec_${secret.toString('base64')}`);
	});
});

describe('webhookHeaders', () => {
	const base = {
		messageId: '3f4a9c2e-0000-4000-8000-0000000000aa',
		endpointId: ID,
		signingKey: ROOT,
		body: '{"a":1}'
	};

	const signed = (version: number, timestamp: string) =>
		signMessage(endpointSecret(ROOT, ID, version), base.messageId, Number(timestamp), base.body);

	it('signs with the current secret alone at version 1', () => {
		const headers = webhookHeaders({ ...base, secretVersion: 1 });

		expect(headers['webhook-id']).toBe(base.messageId);
		expect(headers['webhook-signature']).toBe(signed(1, headers['webhook-timestamp']!));
	});

	it('carries the previous secret alongside the current one after a bump', () => {
		const headers = webhookHeaders({ ...base, secretVersion: 2 });
		const timestamp = headers['webhook-timestamp']!;

		expect(headers['webhook-signature']).toBe(`${signed(2, timestamp)} ${signed(1, timestamp)}`);
	});
});

describe('canaryValue', () => {
	it('differs when the root key differs', () => {
		expect(canaryValue(ROOT)).not.toBe(canaryValue('y'.repeat(32)));
	});

	it('is stable for one root key', () => {
		expect(canaryValue(ROOT)).toBe(canaryValue(ROOT));
	});
});
