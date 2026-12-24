import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
	root,
	test: {
		environment: 'node',
		include: ['tests/bench/**/*.bench.ts'],
		globalSetup: ['./tests/setup/pg-bench.ts'],
		testTimeout: 600_000,
		hookTimeout: 300_000,
		pool: 'forks',
		fileParallelism: false,
		// Otherwise vitest prints no `console.log` of a passing file.
		disableConsoleIntercept: true
	}
});
