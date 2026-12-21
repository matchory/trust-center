import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

// SvelteKit's route announcer (`runtime/components/root.svelte`) carries its visually-hidden
// rules as a `style=""` attribute, which `style-src 'self'` refuses on every page load and
// which the framework gives no option to move. The rules live in `app.css` under
// `#svelte-announcer` instead; this strips the attribute at compile time. It throws when the
// attribute is not found, so a SvelteKit upgrade that changes the file fails the build
// loudly rather than quietly bringing the violation back (security.spec.ts is the net under it).
const ANNOUNCER_STYLE = /\n\t\tstyle="position: absolute;[^"]*"/;
function announcerWithoutInlineStyle(): Plugin {
	return {
		name: 'announcer-without-inline-style',
		enforce: 'pre',
		transform(code, id) {
			if (!id.includes('@sveltejs/kit/src/runtime/components/root.svelte')) return null;
			if (!ANNOUNCER_STYLE.test(code)) {
				throw new Error(
					"SvelteKit's route announcer no longer has the inline style this plugin strips; " +
						'check root.svelte and drop or update announcerWithoutInlineStyle.'
				);
			}
			return code.replace(ANNOUNCER_STYLE, '');
		}
	};
}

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
	//
	// @atlaskit/pragmatic-drag-and-drop for a different reason, and one the build does hit: its
	// subpaths (`/combine`, `/element/adapter`) are directories with a `package.json` and the
	// package has no `exports` map, so the server build's bare `import` of them is a directory
	// import, which Node's ESM loader refuses (ERR_UNSUPPORTED_DIR_IMPORT) on the first page
	// that renders `OrderedTable`. Bundled, Vite resolves them through each `module` field.
	ssr: {
		noExternal: ['@lucide/svelte', '@atlaskit/pragmatic-drag-and-drop']
	},
	plugins: [
		announcerWithoutInlineStyle(),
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
					// `blob:` for the branding page's logo preview, an object URL of the
					// file just chosen. A blob: URL is bound to the origin that made it and
					// can be created only by script running in it, which `script-src` keeps
					// to our own: it admits no third party.
					'img-src': ['self', 'data:', 'blob:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'form-action': ['self'],
					'base-uri': ['self'],
					'object-src': ['none'],
					'frame-ancestors': ['none']
				}
			},
			// The framework's cross-site form check is off, and '*' is the only switch
			// it has: it refuses every form POST without the app's own Origin, and
			// an OAuth client posts a form to `/auth/oauth/token` from a terminal with no
			// Origin at all. `hooks.server.ts` applies the same rule to every route
			// but the token and revocation endpoints (`isCrossSiteFormRequest`).
			// Removing that check without removing this line leaves every form
			// action open to forgery.
			csrf: { trustedOrigins: ['*'] },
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
