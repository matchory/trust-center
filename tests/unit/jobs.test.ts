import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';
import type { JobLocks } from '../../src/lib/server/jobs/runner';

const runJob = vi.fn<typeof import('../../src/lib/server/jobs/runner').runJob>();

const closeJobLocks = vi.fn(async () => {});

vi.mock('../../src/lib/server/jobs/runner', () => ({
	closeJobLocks: () => closeJobLocks(),
	getJobLocks: () => ({}) as JobLocks,
	runJob: (...args: Parameters<typeof runJob>) => runJob(...args)
}));

vi.mock('../../src/lib/server/jobs/health', () => ({ recordJobHealth: async () => {} }));

vi.mock('../../src/lib/server/db/instance', () => ({
	getDb: () => ({}) as Db
}));

// Every other job body would call `getConfig()`, which has no environment here.
const runEgressClaim = vi.fn(async () => {});
const runEgressDeliveries = vi.fn(async () => {});

vi.mock('../../src/lib/server/egress', () => ({
	runEgressClaim: () => runEgressClaim(),
	runEgressDeliveries: () => runEgressDeliveries()
}));

const { JOBS, shutdownJobRunner, startJobRunner, stopJobRunner } =
	await import('../../src/lib/server/jobs');

/** Every other timer still fires; reporting its lock as held keeps its body from running. */
let deliveriesBeforeLockReleased = -1;

function onlyEgress(ran: boolean) {
	deliveriesBeforeLockReleased = -1;
	runJob.mockImplementation(async (_locks, name, fn, afterLock) => {
		if (name !== 'egress:deliver') return { ran: false };
		if (!ran) return { ran: false };
		await fn();
		// Read while the real `runJob` would still hold the lock.
		deliveriesBeforeLockReleased = runEgressDeliveries.mock.calls.length;
		await afterLock?.();
		return { ran: true };
	});
}

afterEach(() => {
	stopJobRunner();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('JOBS', () => {
	it('registers egress:deliver with a phase that runs outside the lock', () => {
		const job = JOBS.find((entry) => entry.name === 'egress:deliver');

		expect(job).toBeDefined();
		expect(job?.everyMs).toBe(15_000);
		// A hook of its own, so the HTTP phase does not run under runJob's lock.
		expect(job?.afterLock).toBeTypeOf('function');
	});

	it('registers auditsink:batch on a minute, shipping outside the lock', () => {
		const job = JOBS.find((entry) => entry.name === 'auditsink:batch');

		expect(job).toBeDefined();
		expect(job?.everyMs).toBe(60_000);
		expect(job?.afterLock).toBeTypeOf('function');
	});
});

describe('startJobRunner', () => {
	it('runs the egress HTTP phase after the locked phase, not inside it', async () => {
		vi.useFakeTimers();
		onlyEgress(true);

		startJobRunner();
		await vi.advanceTimersByTimeAsync(15_000);

		expect(runEgressClaim).toHaveBeenCalledTimes(1);
		expect(runEgressDeliveries).toHaveBeenCalledTimes(1);
		// Zero, not merely claim before deliver: a job that awaited both inside `run` would pass that.
		expect(deliveriesBeforeLockReleased).toBe(0);
	});

	it('skips the HTTP phase when another replica held the lock', async () => {
		vi.useFakeTimers();
		onlyEgress(false);

		startJobRunner();
		await vi.advanceTimersByTimeAsync(15_000);

		expect(runEgressClaim).not.toHaveBeenCalled();
		expect(runEgressDeliveries).not.toHaveBeenCalled();
	});

	it('does not run the HTTP phase when the locked phase throws', async () => {
		vi.useFakeTimers();
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		runEgressClaim.mockRejectedValueOnce(new Error('fan-out failed'));
		onlyEgress(true);

		startJobRunner();
		await vi.advanceTimersByTimeAsync(15_000);

		// A rolled-back claim did not push `next_attempt_at` forward, so its batch would be sent twice.
		expect(runEgressDeliveries).not.toHaveBeenCalled();
		expect(errors).toHaveBeenCalled();
		errors.mockRestore();
	});
});

describe('starting again', () => {
	it('replaces the running timers, also from a fresh evaluation of the module', async () => {
		vi.useFakeTimers();
		onlyEgress(true);

		startJobRunner();
		vi.resetModules();
		const reloaded = await import('../../src/lib/server/jobs');
		reloaded.startJobRunner();
		await vi.advanceTimersByTimeAsync(15_000);

		expect(runEgressClaim).toHaveBeenCalledTimes(1);
	});
});

describe('shutdownJobRunner', () => {
	it('waits for a tick under way, then closes the locks and starts no other', async () => {
		vi.useFakeTimers();
		let finish = () => {};
		runJob.mockImplementation(async (_locks, name) => {
			if (name === 'egress:deliver') await new Promise<void>((resolve) => (finish = resolve));
			return { ran: false };
		});
		startJobRunner();
		await vi.advanceTimersByTimeAsync(15_000);

		const down = shutdownJobRunner();
		await vi.advanceTimersByTimeAsync(0);
		expect(closeJobLocks).not.toHaveBeenCalled();

		finish();
		await down;
		expect(closeJobLocks).toHaveBeenCalledTimes(1);
		const ticks = runJob.mock.calls.length;
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
		expect(runJob).toHaveBeenCalledTimes(ticks);
	});
});

describe('the first tick', () => {
	it('comes within a minute of start for a job whose interval is longer, then on its interval', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		runJob.mockResolvedValue({ ran: false });
		const sweeps = () => runJob.mock.calls.filter(([, name]) => name === 'storage:sweep').length;

		startJobRunner();
		await vi.advanceTimersByTimeAsync(29_000);
		expect(sweeps()).toBe(0);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(sweeps()).toBe(1);

		await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
		expect(sweeps()).toBe(2);
	});
});
