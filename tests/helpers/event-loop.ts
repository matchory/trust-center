import { performance } from 'node:perf_hooks';

/** The share of the time this thread was busy: a ratio, so a slow machine does not move it. */
export async function busyShare(work: () => Promise<unknown>): Promise<number> {
	const before = performance.eventLoopUtilization();
	await work();
	return performance.eventLoopUtilization(before).utilization;
}
