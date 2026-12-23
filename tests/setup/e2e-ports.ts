import { createServer } from 'node:net';

const SERVERS = ['preview', 'origin', 'apiOnly', 'mcpOnly'] as const;
type E2eOrigins = Record<(typeof SERVERS)[number], string>;

function freePorts(count: number): Promise<number[]> {
	// Held open together, so no two get the same port.
	const servers = Array.from({ length: count }, () => createServer());
	return Promise.all(
		servers.map(
			(server) =>
				new Promise<number>((resolve, reject) => {
					server.once('error', reject);
					server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
				})
		)
	).finally(() => servers.forEach((server) => server.close()));
}

const origins = (ports: readonly string[]) =>
	Object.fromEntries(
		SERVERS.map((name, index) => [name, `http://localhost:${ports[index]}`])
	) as E2eOrigins;

/** Awaited by the config, which Playwright evaluates again in every worker: the env carries them. */
export async function provisionE2ePorts(): Promise<E2eOrigins> {
	process.env.E2E_PORTS ??= (await freePorts(SERVERS.length)).join(',');
	return e2eOrigins();
}

export function e2eOrigins(): E2eOrigins {
	const ports = process.env.E2E_PORTS?.split(',');
	if (ports?.length !== SERVERS.length) throw new Error('E2E_PORTS is not set by the config');
	return origins(ports);
}
