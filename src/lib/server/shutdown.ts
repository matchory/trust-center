import { faultFields } from './fault.ts';

type Handler = () => void | Promise<void>;

const HANDLERS = Symbol.for('trust-center.shutdown-handlers');
const holder = globalThis as typeof globalThis & { [HANDLERS]?: Map<string, Handler> };

/**
 * Handlers run one after another, the last registered first: what a handler needs is registered
 * before it. On `globalThis`: each dev reload runs `init` again and would add another listener.
 */
export function onShutdown(name: string, handler: Handler): void {
	if (!holder[HANDLERS]) {
		const handlers = (holder[HANDLERS] = new Map());
		process.on('sveltekit:shutdown', () => void runHandlers(handlers));
	}
	holder[HANDLERS].set(name, handler);
}

async function runHandlers(handlers: Map<string, Handler>): Promise<void> {
	for (const [name, handler] of [...handlers].reverse()) {
		try {
			await handler();
		} catch (cause) {
			console.error(
				JSON.stringify({
					level: 'error',
					scope: 'shutdown',
					handler: name,
					...faultFields(cause)
				})
			);
		}
	}
}
