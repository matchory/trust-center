import { afterEach, describe, expect, it, vi } from 'vitest';

const EVENT = 'sveltekit:shutdown';
const before = process.listenerCount(EVENT);

afterEach(() => {
	const holder = globalThis as Record<symbol, Map<string, () => void> | undefined>;
	for (const handler of holder[Symbol.for('trust-center.shutdown-handlers')]?.values() ?? []) {
		process.off(EVENT, handler);
	}
	delete holder[Symbol.for('trust-center.shutdown-handlers')];
});

describe('onShutdown', () => {
	// What a dev server reload does: `init` runs against a fresh evaluation of
	// the module and registers its handlers again.
	it('keeps one listener per name across fresh evaluations, running the latest', async () => {
		const first = vi.fn();
		const second = vi.fn();

		(await import('../../src/lib/server/shutdown')).onShutdown('jobs', first);
		vi.resetModules();
		(await import('../../src/lib/server/shutdown')).onShutdown('jobs', second);

		expect(process.listenerCount(EVENT)).toBe(before + 1);
		process.emit(EVENT as never);
		expect(first).not.toHaveBeenCalled();
		expect(second).toHaveBeenCalledTimes(1);
	});

	it('keeps handlers of different names side by side', async () => {
		const { onShutdown } = await import('../../src/lib/server/shutdown');
		onShutdown('jobs', () => {});
		onShutdown('telemetry', () => {});

		expect(process.listenerCount(EVENT)).toBe(before + 2);
	});
});
