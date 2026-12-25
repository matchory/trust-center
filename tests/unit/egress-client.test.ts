import { afterEach, describe, expect, it } from 'vitest';
import { postEvent } from '../../src/lib/server/egress/client';
import { parseAllowList } from '../../src/lib/server/egress/destination';
import { webhookFixture } from '../helpers/webhook-server';

/**
 * The fixture listens on loopback, which no allowlist can admit, so these tests pass
 * `pinnedAddress`.
 */
const webhooks = webhookFixture();
const serve = webhooks.serve;

afterEach(webhooks.closeAll);

describe('postEvent', () => {
	it('POSTs the body with the given headers and reports the status', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(200).end('ok');
		});

		// The URL has to name an allowed port, and the fixture's is ephemeral.
		const allow = parseAllowList(`127.0.0.1:${server.port}`);
		const outcome = await postEvent({
			url: server.url,
			enabled: true,
			allow,
			pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
			body: '{"type":"access_request.pending"}',
			contentType: 'application/json',
			headers: { 'webhook-id': 'one' }
		});

		expect(outcome).toEqual({ kind: 'delivered', statusCode: 200 });
		expect(server.requests).toHaveLength(1);
		expect(server.requests[0]?.method).toBe('POST');
		expect(server.requests[0]?.body).toBe('{"type":"access_request.pending"}');
		expect(server.requests[0]?.headers['webhook-id']).toBe('one');
		expect(server.requests[0]?.headers['content-type']).toBe('application/json');
		expect(server.requests[0]?.headers.cookie).toBeUndefined();
	});

	it('refuses a redirect rather than following it', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
		});

		const allow = parseAllowList(`127.0.0.1:${server.port}`);
		const outcome = await postEvent({
			url: server.url,
			enabled: true,
			allow,
			pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
			body: '{}',
			contentType: 'application/json',
			headers: {}
		});

		expect(outcome).toMatchObject({
			kind: 'failed',
			statusCode: 302,
			reason: 'redirect_refused',
			retryable: true
		});
		expect(server.requests).toHaveLength(1);
	});

	/** A receiver that echoes its input would put personal data where no purge reaches. */
	it('never returns the response body', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(200).end('x'.repeat(64 * 1024));
		});

		const allow = parseAllowList(`127.0.0.1:${server.port}`);
		const outcome = await postEvent({
			url: server.url,
			enabled: true,
			allow,
			pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
			body: '{}',
			contentType: 'application/json',
			headers: {}
		});

		expect(outcome).toEqual({ kind: 'delivered', statusCode: 200 });
		expect(JSON.stringify(outcome)).not.toContain('xxxx');
	});

	/**
	 * The host and the pinned address must differ: with 127.0.0.1 for both, this passes without any
	 * pinning.
	 */
	it('connects to the pinned address rather than resolving the hostname', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(200).end('ok');
		});

		const allow = parseAllowList(`hooks.example.test:${server.port}`);
		const outcome = await postEvent({
			url: `http://hooks.example.test:${server.port}/webhook`,
			enabled: true,
			allow,
			pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
			body: '{}',
			contentType: 'application/json',
			headers: {}
		});

		expect(outcome).toEqual({ kind: 'delivered', statusCode: 200 });
		expect(server.requests).toHaveLength(1);
	});

	it('reports a refused destination without making a request', async () => {
		const outcome = await postEvent({
			url: 'https://hooks.example.test/a',
			enabled: true,
			allow: [],
			body: '{}',
			contentType: 'application/json',
			headers: {},
			lookup: async () => [{ address: '169.254.169.254', family: 4 }]
		});

		expect(outcome).toMatchObject({
			kind: 'failed',
			statusCode: null,
			reason: 'destination_denied',
			retryable: false
		});
	});

	it('sends nothing at all when the kill switch is off', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(200).end('ok');
		});

		const allow = parseAllowList(`127.0.0.1:${server.port}`);
		const outcome = await postEvent({
			url: server.url,
			enabled: false,
			allow,
			pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
			body: '{}',
			contentType: 'application/json',
			headers: {}
		});

		expect(outcome).toMatchObject({
			kind: 'failed',
			statusCode: null,
			reason: 'egress_disabled',
			retryable: false
		});
		expect(server.requests).toHaveLength(0);
	});

	it('reports an unvalidatable URL as a terminal failure rather than throwing', async () => {
		const outcome = await postEvent({
			// No allow entry names this port, and only 80 and 443 are open by default.
			url: 'https://hooks.example.test:8443/a',
			enabled: true,
			allow: [],
			body: '{}',
			contentType: 'application/json',
			headers: {}
		});

		expect(outcome).toMatchObject({
			kind: 'failed',
			statusCode: null,
			reason: 'url',
			retryable: false
		});
	});

	it('waits no longer in total for a receiver that keeps sending a little', async () => {
		const drips: ReturnType<typeof setInterval>[] = [];
		const drip = (status: number | null) =>
			serve((request, response) => {
				if (status !== null) response.writeHead(status);
				drips.push(
					setInterval(() => {
						if (status === null) request.socket.write('HTTP/1.1 100 Continue\r\n\r\n');
						else response.write('x');
					}, 20)
				);
			});
		const post = async (server: Awaited<ReturnType<typeof serve>>) =>
			postEvent({
				url: server.url,
				enabled: true,
				allow: parseAllowList(`127.0.0.1:${server.port}`),
				pinnedAddress: { address: '127.0.0.1', family: 4, port: server.port },
				body: '{}',
				contentType: 'application/json',
				headers: {},
				timeoutMs: 200
			});

		try {
			expect(await post(await drip(null))).toMatchObject({ kind: 'failed', reason: 'timeout' });
			expect(await post(await drip(200))).toEqual({ kind: 'delivered', statusCode: 200 });
		} finally {
			drips.forEach(clearInterval);
		}
	});
});
