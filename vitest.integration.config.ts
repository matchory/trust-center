import { defineConfig } from 'vitest/config';

// Files that read or hold the server-wide transaction horizon: anything that calls `awaitHorizon`,
// `holdHorizon` or `currentHorizon`.
const HORIZON = [
	'tests/integration/activity-*.test.ts',
	'tests/integration/api-activity.test.ts',
	'tests/integration/auditsink-*.test.ts',
	'tests/integration/egress-*.test.ts'
];

const shared = {
	environment: 'node',
	testTimeout: 30_000,
	hookTimeout: 120_000,
	pool: 'forks'
} as const;

export default defineConfig({
	test: {
		globalSetup: ['./tests/setup/pg.ts', './tests/setup/minio.ts'],
		projects: [
			{
				test: {
					...shared,
					name: 'parallel',
					include: ['tests/integration/**/*.test.ts'],
					exclude: HORIZON,
					setupFiles: ['./tests/setup/pg-worker.ts']
				}
			},
			{
				test: {
					...shared,
					name: 'horizon',
					include: HORIZON,
					setupFiles: ['./tests/setup/pg-horizon.ts'],
					fileParallelism: false
				}
			}
		]
	}
});
