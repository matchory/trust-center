import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const EVENT = 'sveltekit:shutdown';
const before = process.listeners(EVENT as never);

beforeEach(() => vi.resetModules());

afterEach(() => {
	for (const listener of process.listeners(EVENT as never)) {
		if (!before.includes(listener)) process.off(EVENT, listener as () => void);
	}
	delete (globalThis as Record<symbol, unknown>)[Symbol.for('trust-center.shutdown-handlers')];
	vi.restoreAllMocks();
});

describe('onShutdown', () => {
	it('keeps one handler per name across fresh evaluations, running the latest', async () => {
		const first = vi.fn();
		const second = vi.fn();

		(await import('../../src/lib/server/shutdown')).onShutdown('jobs', first);
		vi.resetModules();
		(await import('../../src/lib/server/shutdown')).onShutdown('jobs', second);

		expect(process.listenerCount(EVENT)).toBe(before.length + 1);
		process.emit(EVENT as never);
		await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1));
		expect(first).not.toHaveBeenCalled();
	});

	it('runs the last registered first, each after the one before has finished', async () => {
		const { onShutdown } = await import('../../src/lib/server/shutdown');
		const order: string[] = [];
		onShutdown('database', () => void order.push('database'));
		onShutdown('jobs', async () => {
			order.push('jobs begin');
			await new Promise((resolve) => setTimeout(resolve, 5));
			order.push('jobs end');
		});

		process.emit(EVENT as never);
		await vi.waitFor(() => expect(order).toEqual(['jobs begin', 'jobs end', 'database']));
	});

	it('runs the rest when one fails, and logs it', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { onShutdown } = await import('../../src/lib/server/shutdown');
		const close = vi.fn();
		onShutdown('database', close);
		onShutdown('telemetry', () => Promise.reject(new Error('collector unreachable')));

		process.emit(EVENT as never);
		await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
		expect(errors).toHaveBeenCalledWith(expect.stringContaining('collector unreachable'));
	});
});
