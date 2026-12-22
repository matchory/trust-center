import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';

export interface RecordedRequest {
	method: string;
	headers: Record<string, string>;
	body: string;
}

export async function startWebhookServer(
	handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<{
	url: string;
	port: number;
	requests: RecordedRequest[];
	close: () => Promise<void>;
}> {
	const requests: RecordedRequest[] = [];

	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			requests.push({
				method: request.method ?? '',
				headers: request.headers as Record<string, string>,
				body: Buffer.concat(chunks).toString('utf8')
			});
			handler(request, response);
		});
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('no port assigned');

	return {
		url: `http://127.0.0.1:${address.port}/webhook`,
		port: address.port,
		requests,
		close: async () => {
			server.closeAllConnections();
			server.close();
			await once(server, 'close');
		}
	};
}

export function webhookFixture() {
	const stops: (() => Promise<void>)[] = [];

	return {
		serve: async (handler: Parameters<typeof startWebhookServer>[0]) => {
			const server = await startWebhookServer(handler);
			stops.push(server.close);
			return server;
		},
		closeAll: async () => {
			// Cleared first: after a failing close, the next teardown must not retry it.
			const pending = stops.splice(0);
			await Promise.all(pending.map((stop) => stop()));
		}
	};
}
