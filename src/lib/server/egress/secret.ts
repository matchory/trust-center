import { createHmac } from 'node:crypto';

/** Permanent: a renamed key would read as "never set" and hide a changed signing key. */
export const CANARY_SETTING_KEY = 'egress.signing_key_canary';

/** Derived, never stored, so a database leak yields no signing material. */
export function endpointSecret(rootKey: string, endpointId: string, version: number): Buffer {
	return createHmac('sha256', rootKey).update(`${endpointId}:${version}`).digest();
}

/** The form the Standard Webhooks libraries take a secret in. */
export function displaySecret(secret: Buffer): string {
	return `whsec_${secret.toString('base64')}`;
}

export function signMessage(
	secret: Buffer,
	messageId: string,
	timestampSeconds: number,
	body: string
): string {
	const signature = createHmac('sha256', secret)
		.update(`${messageId}.${timestampSeconds}.${body}`)
		.digest('base64');
	return `v1,${signature}`;
}

export function webhookHeaders(input: {
	messageId: string;
	endpointId: string;
	secretVersion: number;
	signingKey: string;
	body: string;
}): Record<string, string> {
	const timestamp = Math.floor(Date.now() / 1000);
	// The previous version signs too, so a rotation does not make every consumer answer 401.
	const versions =
		input.secretVersion > 1
			? [input.secretVersion, input.secretVersion - 1]
			: [input.secretVersion];

	return {
		'webhook-id': input.messageId,
		'webhook-timestamp': String(timestamp),
		'webhook-signature': versions
			.map((version) =>
				signMessage(
					endpointSecret(input.signingKey, input.endpointId, version),
					input.messageId,
					timestamp,
					input.body
				)
			)
			.join(' ')
	};
}

export function canaryValue(rootKey: string): string {
	return createHmac('sha256', rootKey).update('canary').digest('hex');
}
