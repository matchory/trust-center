import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// `src/hooks.server.ts` imports through `$lib/...`. SvelteKit resolves that alias via its Vite
		// plugin, which plain Vitest never loads, so it is declared here too for tests that import
		// server modules directly.
		alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) }
	},
	// `@lucide/svelte`'s icon barrel imports raw `.svelte` source (see the matching comment in
	// vite.config.ts's `ssr.noExternal`) — this config is separate from vite.config.ts and loads
	// no plugins by default, so plain Vitest hands Node a `.svelte` file and it fails with
	// ERR_UNKNOWN_FILE_EXTENSION. Needed once `src/lib/admin/sections.ts` started importing icons.
	plugins: [svelte()],
	test: {
		environment: 'node',
		include: ['tests/unit/**/*.test.ts']
	}
});
