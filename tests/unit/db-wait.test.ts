import { describe, expect, it } from 'vitest';
import { waitForDatabase } from '../../src/lib/server/db/wait';

/** Drizzle's shape: the driver's coded error sits under a wrapper with none. */
function driverError(code: string): Error {
	return new Error('Failed query: select 1', {
		cause: Object.assign(new Error('postgres://tc:secret@db/tc refused'), { code })
	});
}

/** A clock that only moves when the code under test sleeps. */
function fakeTime() {
	let now = 0;
	const sleeps: number[] = [];
	return {
		sleeps,
		now: () => now,
		sleep: async (ms: number) => {
			sleeps.push(ms);
			now += ms;
		}
	};
}

/** Fails with each code in turn, then succeeds; counts the calls. */
function probeFailing(...codes: string[]) {
	let calls = 0;
	return {
		calls: () => calls,
		probe: async () => {
			const code = codes[calls++];
			if (code) throw driverError(code);
		}
	};
}

describe('waitForDatabase', () => {
	it('waits out a database that is not reachable yet, backing off', async () => {
		const time = fakeTime();
		const logged: string[] = [];
		const { probe, calls } = probeFailing('ENOTFOUND', 'ECONNREFUSED', '57P03');

		await waitForDatabase(probe, { ...time, log: (line) => logged.push(line) });

		expect(calls()).toBe(4);
		expect(time.sleeps).toEqual([500, 1000, 2000]);
		expect(logged[0]).toContain('database not reachable yet (ENOTFOUND), retrying');
	});

	it('fails at once on an answer, such as a wrong password', async () => {
		const time = fakeTime();
		const { probe, calls } = probeFailing('28P01');

		await expect(waitForDatabase(probe, { ...time, log: () => {} })).rejects.toThrow(
			'Database check failed: 28P01'
		);
		expect(calls()).toBe(1);
		expect(time.sleeps).toEqual([]);
	});

	it('gives up after the timeout, naming the last code', async () => {
		const time = fakeTime();
		const { probe } = probeFailing(...Array<string>(100).fill('ECONNREFUSED'));

		await expect(
			waitForDatabase(probe, { ...time, timeoutMs: 10_000, log: () => {} })
		).rejects.toThrow('Database not reachable after 10s: ECONNREFUSED');
		// 500 + 1000 + 2000 + 4000 = 7500; the next, capped at 5000, would pass the deadline.
		expect(time.sleeps).toEqual([500, 1000, 2000, 4000]);
	});

	it('keeps the connection string out of what it logs and throws', async () => {
		const time = fakeTime();
		const logged: string[] = [];
		const { probe } = probeFailing('ECONNREFUSED', '3D000');

		const message = await waitForDatabase(probe, {
			...time,
			log: (line) => logged.push(line)
		}).then(
			() => 'resolved',
			(cause: Error) => cause.message
		);

		expect(message).toBe('Database check failed: 3D000');
		expect([message, ...logged].join('\n')).not.toContain('secret');
	});
});
