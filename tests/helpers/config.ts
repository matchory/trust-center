import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The environment `getConfig()` parses, for a file whose code under test reads
 * configuration itself — the decision, the invitation, verification, activation.
 * Call it before the first such call: the parse is memoised per process, and each
 * integration file runs in a fork of its own, so what one file sets here reaches
 * no other.
 *
 * `LOCALES` is the `['de', 'en']` the suites seed agreements in.
 */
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
