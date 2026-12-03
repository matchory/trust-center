import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// @lucide/svelte ships its icons as raw `.svelte` source behind the package's `svelte`
	// export condition — its `.js` entry points are thin wrappers that themselves
	// `import ... from './icon-name.svelte'`. vite-plugin-svelte only auto-noExternals `svelte`
	// itself, not third-party Svelte component packages, so in dev SvelteKit's SSR module
	// loader leaves this package external and hands Node a raw `.svelte` file to `import()`,
	// which Node's ESM loader rejects with ERR_UNKNOWN_FILE_EXTENSION. `vite build` bundles
	// every SSR dependency regardless of externalization, so production was never affected —
	// only `pnpm dev` 500s. noExternal forces Vite to process the package (and its `.svelte`
	// files) through the Svelte plugin in dev too.
	ssr: {
		noExternal: ['@lucide/svelte']
	},
	plugins: [
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide'
			// No `strategy`: hooks.server.ts and hooks.client.ts both overwrite Paraglide's locale
			// resolver, so any strategy configured here is dead configuration.
			// See src/lib/i18n/compiled.ts.
		}),
		tailwindcss(),
		sveltekit({
			preprocess: vitePreprocess(),
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self'],
					'img-src': ['self', 'data:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'form-action': ['self'],
					'base-uri': ['self'],
					'object-src': ['none'],
					'frame-ancestors': ['none']
				}
			},
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// adapter-node: the product ships as one container behind whatever reverse proxy the operator
			// already runs.
			adapter: adapter()
		})
	]
});
