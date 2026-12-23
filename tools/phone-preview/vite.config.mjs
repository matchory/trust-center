import { readFileSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vite';
import base from '../../vite.config.ts';

const { PHONE_HOST, PHONE_TLS_CERT, PHONE_TLS_KEY } = process.env;
if (!PHONE_HOST || !PHONE_TLS_CERT || !PHONE_TLS_KEY) {
	throw new Error('Set PHONE_HOST, PHONE_TLS_CERT and PHONE_TLS_KEY.');
}

export default defineConfig(async (env) =>
	mergeConfig(typeof base === 'function' ? await base(env) : base, {
		server: {
			host: '127.0.0.1',
			port: Number(process.env.PORT ?? 5173),
			strictPort: true,
			allowedHosts: [PHONE_HOST],
			https: { cert: readFileSync(PHONE_TLS_CERT), key: readFileSync(PHONE_TLS_KEY) }
		}
	})
);
