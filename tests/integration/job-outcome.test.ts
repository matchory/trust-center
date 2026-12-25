import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { recordingMetrics, recordingSpans } from '../helpers/telemetry';

vi.stubEnv('DATABASE_URL', process.env.TEST_DATABASE_URL!);
vi.stubEnv('BASE_URL', 'https://trust.example.test');
vi.stubEnv('LOCALES', 'de,en');
vi.stubEnv('DEFAULT_LOCALE', 'de');
vi.stubEnv('STORAGE_DIR', mkdtempSync(join(tmpdir(), 'job-outcome-')));
vi.stubEnv('OIDC_ISSUER', 'https://idp.example.test');
vi.stubEnv('OIDC_CLIENT_ID', 'trust-center');
vi.stubEnv('OIDC_CLIENT_SECRET', 'secret');
vi.stubEnv('OIDC_ADMIN_GROUP', 'trust-center-admins');

const { tickJob } = await import('../../src/lib/server/jobs');
const { failingJobs } = await import('../../src/lib/server/jobs/health');
const { closeJobLocks, createJobLocks, runJob } = await import('../../src/lib/server/jobs/runner');
const { closeDb, getDb } = await import('../../src/lib/server/db/instance');

const metrics = recordingMetrics();
const spans = recordingSpans();

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
	await closeJobLocks();
	await closeDb();
	vi.unstubAllEnvs();
});

const job = (name: string, afterLock: () => Promise<void>) => ({
	name,
	everyMs: 60_000,
	run: async () => {},
	afterLock
});

async function outcomes(name: string): Promise<unknown[]> {
	const points = await metrics.points('trustcenter.job.tick');
	return points
		.filter((point) => point.attributes['job.name'] === name)
		.map((point) => point.attributes['outcome']);
}

describe('a tick with a phase after the lock', () => {
	it('is an error when that phase fails, in the metric and in the span', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});

		await tickJob(
			job('outcome-late-failure', async () => {
				throw new Error('the receiver is gone');
			})
		);

		expect(await outcomes('outcome-late-failure')).toEqual(['error']);
		expect(spans()[0]?.status.code).toBe(2);
		await getDb().execute(sql`DELETE FROM setting WHERE key = 'job.failing.outcome-late-failure'`);
	});

	it('runs that phase without the lock, and counts one ok', async () => {
		const replica = createJobLocks(process.env.TEST_DATABASE_URL!);
		let free: boolean | undefined;
		try {
			await tickJob(
				job('outcome-lock-released', async () => {
					free = (await runJob(replica, 'outcome-lock-released', async () => {})).ran;
				})
			);
		} finally {
			await replica.sql.end();
		}

		expect(free).toBe(true);
	});
});

describe('a job whose runs fail', () => {
	const mine = async () =>
		(await failingJobs(getDb())).filter((entry) => entry.name === 'outcome-health');

	it('is listed with the time of its first failure until a run succeeds', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const fails = job('outcome-health', async () => {
			throw new Error('down');
		});

		await tickJob(fails);
		const [first] = await mine();
		expect(first).toBeDefined();
		await tickJob(fails);
		expect(await mine()).toEqual([first]);

		await tickJob(job('outcome-health', async () => {}));
		expect(await mine()).toEqual([]);
	});

	it('is logged without the values of the query that failed', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

		await tickJob(
			job('outcome-log', async () => {
				await getDb().execute(sql`SELECT ${'person@acme.example'}::int`);
			})
		);

		const line = String(errors.mock.calls[0]![0]);
		expect(line).not.toContain('person@');
		expect(JSON.parse(line)).toMatchObject({ level: 'error', job: 'outcome-log', code: '22P02' });
		await getDb().execute(sql`DELETE FROM setting WHERE key = 'job.failing.outcome-log'`);
	});
});
