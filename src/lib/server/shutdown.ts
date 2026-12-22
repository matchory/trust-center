type Handler = () => void;

const HANDLERS = Symbol.for('trust-center.shutdown-handlers');
const holder = globalThis as typeof globalThis & { [HANDLERS]?: Map<string, Handler> };

/** On `globalThis`: each dev reload runs `init` again and would add another listener. */
export function onShutdown(name: string, handler: Handler): void {
	const handlers = (holder[HANDLERS] ??= new Map());
	const previous = handlers.get(name);
	if (previous) process.off('sveltekit:shutdown', previous);
	handlers.set(name, handler);
	process.on('sveltekit:shutdown', handler);
}
