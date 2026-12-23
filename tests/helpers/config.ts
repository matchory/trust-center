import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Call before the first `getConfig()`: the parse is memoised, and each integration file is a process. */
export function useTestConfig(overrides: Record<string, string> = {}): void {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: join(tmpdir(), 'trust-center-tests'),
		...overrides
	});
}
