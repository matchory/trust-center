import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * Every job's first tick lands within the same minute of a start, so all of
 * them holding their lock at once is the ordinary case, not a corner. A lock
 * that took a connection from the pool the job bodies draw from left every
 * body waiting for a connection held by a lock waiting for its body: with ten
 * jobs and a pool of ten, the process stopped running jobs for good, and
 * postgres-js waits for a free connection without a limit.
 *
 * A pool of two makes that certain rather than likely. The environment is set
 * before the modules load, since `getConfig()` and `getDb()` are memoised on
 * first call.
 */
vi.stubEnv('DATABASE_URL', process.env.TEST_DATABASE_URL!);
vi.stubEnv('DATABASE_POOL_MAX', '2');
vi.stubEnv('BASE_URL', 'https://trust.example.test');
vi.stubEnv('LOCALES', 'de,en');
vi.stubEnv('DEFAULT_LOCALE', 'de');
vi.stubEnv('STORAGE_DIR', mkdtempSync(join(tmpdir(), 'job-pool-')));
vi.stubEnv('OIDC_ISSUER', 'https://idp.example.test');
vi.stubEnv('OIDC_CLIENT_ID', 'trust-center');
vi.stubEnv('OIDC_CLIENT_SECRET', 'secret');
vi.stubEnv('OIDC_ADMIN_GROUP', 'trust-center-admins');
vi.stubEnv('SMTP_URL', '');

const { JOBS, tickJob } = await import('../../src/lib/server/jobs');
const { closeJobLocks } = await import('../../src/lib/server/jobs/runner');

afterAll(async () => {
	await closeJobLocks();
	vi.unstubAllEnvs();
});

describe('the job runner', () => {
	it('runs a tick of every job at once on a pool smaller than the number of jobs', async () => {
		const errors = vi.spyOn(console, 'error');
		const ran: string[] = [];

		await Promise.all(
			JOBS.map(async (job) => {
				await tickJob(job);
				ran.push(job.name);
			})
		);

		expect(ran.sort()).toEqual(JOBS.map((job) => job.name).sort());
		// `tickJob` logs rather than throws, so a job that failed would pass the
		// assertion above.
		expect(errors).not.toHaveBeenCalled();
	}, 20_000);
});
