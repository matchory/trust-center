import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	// `@lucide/svelte` ships raw `.svelte` files, which Node cannot import without this plugin.
	plugins: [svelte()],
	test: {
		environment: 'node',
		include: ['tests/unit/**/*.test.ts'],
		// A file's first import of the hooks is compiled from cold, past the default five seconds.
		testTimeout: 30_000
	}
});
