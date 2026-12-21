type Handler = () => void;

const HANDLERS = Symbol.for('trust-center.shutdown-handlers');
const holder = globalThis as typeof globalThis & { [HANDLERS]?: Map<string, Handler> };

/**
 * Runs `handler` on adapter-node's `sveltekit:shutdown`, once per `name`.
 *
 * `init` registers these, and the dev server runs `init` again on every server
 * reload: a bare `process.on` there added one more listener per reload, each
 * holding the old evaluation's code, until Node warned of a leak past ten. The
 * handlers are kept per name on `globalThis` — a module variable would be as
 * fresh as the reload — and a later registration replaces the earlier one, so
 * the latest code is what runs at shutdown. In production `init` runs once.
 */
export function onShutdown(name: string, handler: Handler): void {
	const handlers = (holder[HANDLERS] ??= new Map());
	const previous = handlers.get(name);
	if (previous) process.off('sveltekit:shutdown', previous);
	handlers.set(name, handler);
	process.on('sveltekit:shutdown', handler);
}
