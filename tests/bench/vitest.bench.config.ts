import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * The benchmark's own config, deliberately not wired into a package.json
 * script and matching neither `vitest.config.ts` (`tests/unit/**`) nor
 * `vitest.integration.config.ts` (`tests/integration/**`).
 *
 * A benchmark asserts nothing about a number a shared CI runner cannot
 * reproduce, so running it there would only add a flaky test. It is run by
 * hand when the question "what does the limiter cost?" is asked again:
 *
 *   npx vitest run --config tests/bench/vitest.bench.config.ts
 */
const root = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
	root,
	resolve: {
		// Same reason as the other two configs: server modules import through
		// `$lib` and plain Vitest never loads SvelteKit's plugin.
		alias: { $lib: fileURLToPath(new URL('../../src/lib', import.meta.url)) }
	},
	test: {
		environment: 'node',
		include: ['tests/bench/**/*.bench.ts'],
		// The same Testcontainers Postgres the integration suite migrates, so
		// the measurement runs against the shipped schema and indexes rather
		// than a hand-built table. `minio.ts` is not needed here.
		globalSetup: ['./tests/setup/pg.ts'],
		// A sweep is minutes, not seconds, and a timeout that kills it mid-run
		// reports a number that is not the one being measured.
		testTimeout: 600_000,
		hookTimeout: 300_000,
		pool: 'forks',
		fileParallelism: false,
		// The measurement *is* the console output. Vitest's default reporter
		// intercepts and buffers `console.log` from inside a test and, on a
		// passing file, prints none of it — so without this the run reports
		// "4 passed" and no numbers at all.
		disableConsoleIntercept: true
	}
});
