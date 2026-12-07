import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

// No alias for `#lib`: it is a package.json subpath import, which Vite resolves
// without SvelteKit's plugin, so plain Vitest reaches it unaided.
export default defineConfig({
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
