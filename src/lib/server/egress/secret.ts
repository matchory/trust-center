import { createHmac } from 'node:crypto';

/** Permanent: a renamed key would read as "never set" and hide a changed signing key. */
export const CANARY_SETTING_KEY = 'egress.signing_key_canary';

/** Derived, never stored, so a database leak yields no signing material. */
export function endpointSecret(rootKey: string, endpointId: string, version: number): Buffer {
	return createHmac('sha256', rootKey).update(`${endpointId}:${version}`).digest();
}

export function signBody(secret: Buffer, timestampSeconds: number, body: string): string {
	return createHmac('sha256', secret).update(`${timestampSeconds}.${body}`).digest('hex');
}

export function signatureHeader(
	secrets: readonly Buffer[],
	timestampSeconds: number,
	body: string
): string {
	const signatures = secrets.map((secret) => `v1=${signBody(secret, timestampSeconds, body)}`);
	return [`t=${timestampSeconds}`, ...signatures].join(',');
}

export function eventHeaders(input: {
	action: string;
	deliveryId: string;
	endpointId: string;
	secretVersion: number;
	signingKey: string | undefined;
	body: string;
}): Record<string, string> {
	const headers: Record<string, string> = {
		'x-trust-center-event': input.action,
		'x-trust-center-delivery': input.deliveryId
	};

	if (input.signingKey === undefined) return headers;

	const secrets = [endpointSecret(input.signingKey, input.endpointId, input.secretVersion)];
	// The previous version signs too, so a rotation does not make every consumer answer 401.
	if (input.secretVersion > 1) {
		secrets.push(endpointSecret(input.signingKey, input.endpointId, input.secretVersion - 1));
	}

	headers['x-trust-center-signature'] = signatureHeader(
		secrets,
		Math.floor(Date.now() / 1000),
		input.body
	);
	return headers;
}

export function canaryValue(rootKey: string): string {
	return createHmac('sha256', rootKey).update('canary').digest('hex');
}
