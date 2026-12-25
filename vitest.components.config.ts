import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { mergeConfig } from 'vite';
import { defineConfig } from 'vitest/config';
import app from './vite.config.ts';

const kitRuntime = (path: string) =>
	fileURLToPath(new URL(`./node_modules/@sveltejs/kit/src/runtime/${path}`, import.meta.url));

export default defineConfig((env) =>
	mergeConfig(app(env), {
		resolve: {
			alias: {
				'kit-runtime/client': kitRuntime('client/client-entry.js'),
				'kit-runtime/transport': kitRuntime('app/internal/transport.js')
			}
		},
		// Bundled, they would be a second Kit beside the one the components import.
		optimizeDeps: { exclude: ['kit-runtime/client', 'kit-runtime/transport'] },
		test: {
			include: ['tests/components/**/*.test.ts'],
			setupFiles: ['./tests/components/setup.ts'],
			restoreMocks: true,
			browser: {
				enabled: true,
				headless: true,
				provider: playwright(),
				screenshotFailures: false,
				instances: [{ browser: 'chromium', viewport: { width: 1280, height: 900 } }]
			}
		}
	})
);
