import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/lib/server/config/parse';

const COMPILED = ['de', 'en'] as const;

const SECRET = 'Sentinel0secret0value0do0not0log';

const valid = {
	DATABASE_URL: `postgres://tc:${SECRET}-db@localhost:5432/tc`,
	BASE_URL: 'https://trust.example.com',
	LOCALES: 'de,en',
	DEFAULT_LOCALE: 'de',
	OIDC_ISSUER: 'https://idp.example.com',
	OIDC_CLIENT_ID: 'trust-center',
	OIDC_CLIENT_SECRET: `${SECRET}-oidc`,
	OIDC_ADMIN_GROUP: 'trust-center-admins'
};

describe('a refused configuration', () => {
	it('names the variables it refuses and none of the secrets it was given', () => {
		const env = {
			...valid,
			EVENT_SIGNING_KEY: SECRET.slice(0, 20),
			SLACK_BOT_TOKEN: `${SECRET}-slack`,
			TEAMS_APP_SECRET: `${SECRET}-teams`,
			SMTP_URL: `smtp//mailer:${SECRET}-smtp@mail.example`,
			STORAGE_S3_SECRET_ACCESS_KEY: `${SECRET}-s3`,
			AUDIT_SINK_S3_SECRET_ACCESS_KEY: `${SECRET}-sink`
		};

		let message = '';
		try {
			parseConfig(env, COMPILED);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		for (const name of [
			'EVENT_SIGNING_KEY',
			'SLACK_BOT_TOKEN',
			'TEAMS_APP_ID',
			'SMTP_URL',
			'STORAGE_S3_BUCKET',
			'AUDIT_SINK_S3_SECRET_ACCESS_KEY'
		]) {
			expect(message).toContain(name);
		}
		expect(message).not.toContain(SECRET.slice(0, 20));
	});
});
