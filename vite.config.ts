import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

// `style-src 'self'` refuses the announcer's inline style; its rules live in `app.css` instead.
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

// Generated code nobody steps through, and its inline maps were 11 MB of every dev page load.
function messagesWithoutSourceMaps(): Plugin {
	return {
		name: 'messages-without-source-maps',
		apply: 'serve',
		transform(code, id) {
			return id.includes('/src/lib/paraglide/') ? { code, map: { mappings: '' } } : null;
		}
	};
}

// Vite bundles a worker for the browser only, so the server's PDF worker is emitted as an entry here.
function pdfWorkerEntry(): Plugin {
	const WORKER_URL = "new URL('./worker.ts', import.meta.url)";
	let entry: string | undefined;
	return {
		name: 'pdf-worker-entry',
		apply: 'build',
		enforce: 'pre',
		transform(code, id) {
			if (!id.endsWith('/src/lib/server/pdf/pool.ts')) return null;
			if (!code.includes(WORKER_URL)) {
				throw new Error(`pdf/pool.ts no longer starts its worker from ${WORKER_URL}.`);
			}
			entry = this.emitFile({
				type: 'chunk',
				id: id.replace(/pool\.ts$/, 'worker.ts'),
				name: 'pdf-worker'
			});
			return code.replace(WORKER_URL, `new URL(import.meta.ROLLUP_FILE_URL_${entry})`);
		},
		// Vite's own answer is an address below the site's base, not a file beside the chunk.
		resolveFileUrl({ referenceId, relativePath }) {
			if (referenceId !== entry) return null;
			return `new URL(${JSON.stringify(relativePath)}, import.meta.url).href`;
		}
	};
}

export default defineConfig(({ command }) => ({
	// Node can import none of them when Vite externalizes them: lucide and LayerChart ship raw
	// `.svelte` files, and the drag-and-drop package's subpaths are directories without an `exports`
	// map.
	ssr: {
		noExternal: [
			'@lucide/svelte',
			'@atlaskit/pragmatic-drag-and-drop',
			'layerchart',
			/^@layerstack\//
		]
	},
	plugins: [
		announcerWithoutInlineStyle(),
		messagesWithoutSourceMaps(),
		pdfWorkerEntry(),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			// Both are files on disk, which Vitest needs: it runs without this plugin. One module per
			// message is some two thousand requests a page from the dev server.
			outputStructure: command === 'serve' ? 'locale-modules' : 'message-modules'
			// No `strategy`: both hooks overwrite Paraglide's locale resolver.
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
					// `blob:` for the logo preview. Only script of our own origin can create one.
					'img-src': ['self', 'data:', 'blob:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'form-action': ['self'],
					'base-uri': ['self'],
					'object-src': ['none'],
					'frame-ancestors': ['none']
				}
			},
			// Off because OAuth clients post forms with no Origin. `isCrossSiteFormRequest` in
			// `hooks.server.ts` replaces it: without that, every form action is open to forgery.
			csrf: { trustedOrigins: ['*'] },
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			adapter: adapter()
		})
	]
}));
