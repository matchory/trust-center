import { createHmac } from 'node:crypto';

export const E2E_SLACK_SIGNING_SECRET = 'e2e-slack-signing-secret'.padEnd(32, 'x');

export function signedSlackRequest(payload: unknown, secret = E2E_SLACK_SIGNING_SECRET) {
	const data = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac('sha256', secret).update(`v0:${timestamp}:${data}`).digest('hex');
	return {
		data,
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			'x-slack-request-timestamp': timestamp,
			'x-slack-signature': `v0=${signature}`
		}
	};
}
