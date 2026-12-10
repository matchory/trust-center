import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	// `@lucide/svelte`'s icon barrel imports raw `.svelte` source (see the matching comment in
	// vite.config.ts's `ssr.noExternal`) — this config is separate from vite.config.ts and loads
	// no plugins by default, so plain Vitest hands Node a `.svelte` file and it fails with
	// ERR_UNKNOWN_FILE_EXTENSION. Needed once `src/lib/admin/sections.ts` started importing icons.
	plugins: [svelte()],
	test: {
		environment: 'node',
		include: ['tests/unit/**/*.test.ts'],
		// Not the 5s default. Nothing in this suite waits on a network or a
		// database, so a unit test's duration measures how busy the machine is:
		// the exhaustive rule-tier sweep and a file's first, cold import took
		// 3.6–5.4s with the integration suite running beside them, and timed out
		// in three runs of five (UNIT-FOUR-OFF). A hang is still caught, later.
		testTimeout: 20_000
	}
});
