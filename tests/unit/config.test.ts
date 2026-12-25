import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/lib/server/config/parse';

const COMPILED = ['de', 'en'] as const;

const valid = {
	DATABASE_URL: 'postgres://tc:tc@localhost:5432/tc',
	BASE_URL: 'https://trust.example.com',
	LOCALES: 'de,en',
	DEFAULT_LOCALE: 'de',
	OIDC_ISSUER: 'https://idp.example.com',
	OIDC_CLIENT_ID: 'trust-center',
	OIDC_CLIENT_SECRET: 'secret',
	OIDC_ADMIN_GROUP: 'trust-center-admins'
};

describe('parseConfig', () => {
	it('parses a valid environment', () => {
		const config = parseConfig(valid, COMPILED);
		expect(config.databaseUrl).toBe('postgres://tc:tc@localhost:5432/tc');
		expect(config.baseUrl).toBe('https://trust.example.com');
		expect(config.oidc.adminGroup).toBe('trust-center-admins');
	});

	it('strips a trailing slash from BASE_URL, so paths concatenate cleanly', () => {
		expect(
			parseConfig({ ...valid, BASE_URL: 'https://trust.example.com/' }, COMPILED).baseUrl
		).toBe('https://trust.example.com');
	});

	it('parses the enabled locale set, trimming whitespace', () => {
		expect(parseConfig({ ...valid, LOCALES: ' de , en ' }, COMPILED).locales).toEqual(['de', 'en']);
	});

	it('accepts a proper subset of the compiled locales', () => {
		const config = parseConfig({ ...valid, LOCALES: 'de', DEFAULT_LOCALE: 'de' }, COMPILED);
		expect(config.locales).toEqual(['de']);
		expect(config.defaultLocale).toBe('de');
	});

	it('rejects a locale with no compiled catalog, naming it and the compiled set', () => {
		expect(() => parseConfig({ ...valid, LOCALES: 'de,fr' }, COMPILED)).toThrowError(
			/LOCALES[\s\S]*fr[\s\S]*de, en/
		);
	});

	it('rejects a default locale that is not enabled', () => {
		expect(() =>
			parseConfig({ ...valid, LOCALES: 'de', DEFAULT_LOCALE: 'en' }, COMPILED)
		).toThrowError(/DEFAULT_LOCALE/);
	});

	it('defaults the groups claim to "groups"', () => {
		expect(parseConfig(valid, COMPILED).oidc.groupsClaim).toBe('groups');
	});

	it('defaults the requested scopes to the standard ones, which Entra ID accepts', () => {
		expect(parseConfig(valid, COMPILED).oidc.scopes).toBe('openid email profile');
	});

	it('accepts extra scopes, normalising the whitespace between them', () => {
		const config = parseConfig(
			{ ...valid, OIDC_SCOPES: '  openid   email profile groups ' },
			COMPILED
		);
		expect(config.oidc.scopes).toBe('openid email profile groups');
	});

	it('refuses scopes that leave out "openid"', () => {
		expect(() => parseConfig({ ...valid, OIDC_SCOPES: 'email profile' }, COMPILED)).toThrowError(
			/OIDC_SCOPES/
		);
	});

	it('defaults the session TTL to 12 hours', () => {
		expect(parseConfig(valid, COMPILED).sessionTtlHours).toBe(12);
	});

	it('defaults the storage directory and the upload limit', () => {
		const config = parseConfig(valid, COMPILED);
		expect(config.storageDir).toBe('./data/storage');
		expect(config.maxUploadBytes).toBe(25 * 1024 * 1024);
	});

	it('defaults the pool to ten connections, reads DATABASE_POOL_MAX and refuses zero', () => {
		expect(parseConfig(valid, COMPILED).databasePoolMax).toBe(10);
		expect(parseConfig({ ...valid, DATABASE_POOL_MAX: '25' }, COMPILED).databasePoolMax).toBe(25);
		expect(() => parseConfig({ ...valid, DATABASE_POOL_MAX: '0' }, COMPILED)).toThrow(
			/DATABASE_POOL_MAX/
		);
	});

	it('converts MAX_UPLOAD_MB to bytes', () => {
		expect(parseConfig({ ...valid, MAX_UPLOAD_MB: '4' }, COMPILED).maxUploadBytes).toBe(4194304);
	});

	it('leaves the approver group undefined when unset', () => {
		expect(parseConfig(valid, COMPILED).oidc.approverGroup).toBeUndefined();
	});

	it('leaves the contributor group undefined when unset or blank, and reads it when set', () => {
		expect(parseConfig(valid, COMPILED).oidc.contributorGroup).toBeUndefined();
		expect(
			parseConfig({ ...valid, OIDC_CONTRIBUTOR_GROUP: '' }, COMPILED).oidc.contributorGroup
		).toBeUndefined();
		expect(
			parseConfig({ ...valid, OIDC_CONTRIBUTOR_GROUP: 'tc-contributors' }, COMPILED).oidc
				.contributorGroup
		).toBe('tc-contributors');
	});

	it('names every missing variable in one error', () => {
		expect(() => parseConfig({}, COMPILED)).toThrowError(
			/DATABASE_URL[\s\S]*LOCALES[\s\S]*OIDC_CLIENT_ID/
		);
	});

	it('rejects a non-URL issuer', () => {
		expect(() => parseConfig({ ...valid, OIDC_ISSUER: 'not-a-url' }, COMPILED)).toThrowError(
			/OIDC_ISSUER/
		);
	});
});

describe('optional variables left blank', () => {
	it('treats an empty value as unset rather than invalid', () => {
		// `.env.example` spells "unset" as `KEY=`.
		const config = parseConfig(
			{
				...valid,
				SMTP_URL: '',
				STAFF_NOTIFICATION_EMAIL: '',
				OIDC_APPROVER_GROUP: ''
			},
			COMPILED
		);

		expect(config.mail.smtpUrl).toBeUndefined();
		expect(config.mail.staffNotificationEmail).toBeUndefined();
		expect(config.oidc.approverGroup).toBeUndefined();
	});

	it('still rejects a value that is present but malformed', () => {
		expect(() =>
			parseConfig({ ...valid, STAFF_NOTIFICATION_EMAIL: 'not-an-email' }, ['de', 'en'])
		).toThrow(/STAFF_NOTIFICATION_EMAIL/);
	});
});

describe('telemetry configuration', () => {
	it('is inert when no endpoint is set', () => {
		const config = parseConfig(valid, COMPILED);
		expect(config.telemetry.endpoint).toBeUndefined();
		expect(config.telemetry.serviceName).toBe('trust-center');
		expect(config.telemetry.headers).toEqual({});
		expect(config.telemetry.sampleRatio).toBe(1);
	});

	it('parses an endpoint, a service name and a ratio', () => {
		const config = parseConfig(
			{
				...valid,
				OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example.com:4318',
				OTEL_SERVICE_NAME: 'trust-center-staging',
				OTEL_TRACES_SAMPLER_ARG: '0.25'
			},
			COMPILED
		);
		expect(config.telemetry.endpoint).toBe('https://collector.example.com:4318');
		expect(config.telemetry.serviceName).toBe('trust-center-staging');
		expect(config.telemetry.sampleRatio).toBe(0.25);
	});

	it('parses headers into a record, keeping values containing "="', () => {
		const config = parseConfig(
			{ ...valid, OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer a=b, x-tenant=acme' },
			COMPILED
		);
		expect(config.telemetry.headers).toEqual({
			authorization: 'Bearer a=b',
			'x-tenant': 'acme'
		});
	});

	it('refuses a header entry with no "=" rather than dropping it', () => {
		expect(() =>
			parseConfig({ ...valid, OTEL_EXPORTER_OTLP_HEADERS: 'garbage' }, COMPILED)
		).toThrow();
	});

	it('refuses a header entry with an empty key', () => {
		expect(() =>
			parseConfig({ ...valid, OTEL_EXPORTER_OTLP_HEADERS: '=secret' }, COMPILED)
		).toThrow();
	});

	it('accepts a trailing comma, which the parser skips', () => {
		const config = parseConfig(
			{ ...valid, OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer t,' },
			COMPILED
		);
		expect(config.telemetry.headers).toEqual({ authorization: 'Bearer t' });
	});

	it('refuses a header string that yields no pairs', () => {
		expect(() => parseConfig({ ...valid, OTEL_EXPORTER_OTLP_HEADERS: ',' }, COMPILED)).toThrow();
	});

	it('strips a trailing slash from the endpoint', () => {
		const config = parseConfig(
			{ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.internal:4318/' },
			COMPILED
		);
		expect(config.telemetry.endpoint).toBe('https://otel.internal:4318');
	});

	it('refuses an endpoint that is not a URL', () => {
		expect(() =>
			parseConfig({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: 'collector:4318' }, COMPILED)
		).toThrow();
	});

	it('refuses a sampler ratio outside 0..1', () => {
		expect(() => parseConfig({ ...valid, OTEL_TRACES_SAMPLER_ARG: '2' }, COMPILED)).toThrow();
	});

	it('treats a blank sample ratio as the documented default 1, not as 0', () => {
		const config = parseConfig({ ...valid, OTEL_TRACES_SAMPLER_ARG: '' }, COMPILED);
		expect(config.telemetry.sampleRatio).toBe(1);
	});
});

describe('inbound API rate limit', () => {
	it('defaults to the published 120 per minute', () => {
		expect(parseConfig(valid, COMPILED).apiRateLimitPerMinute).toBe(120);
	});

	it('reads a raised budget', () => {
		expect(
			parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: '600' }, COMPILED).apiRateLimitPerMinute
		).toBe(600);
	});

	it('treats a blank value as the default rather than as zero', () => {
		expect(
			parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: '' }, COMPILED).apiRateLimitPerMinute
		).toBe(120);
	});

	// Zero is neither "unlimited" nor "off": every call would answer 429.
	it('refuses zero and negatives', () => {
		for (const value of ['0', '-1']) {
			expect(() =>
				parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: value }, COMPILED)
			).toThrowError(/API_RATE_LIMIT_PER_MINUTE/);
		}
	});

	it('refuses a fractional and a non-numeric budget', () => {
		for (const value of ['12.5', 'lots']) {
			expect(() =>
				parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: value }, COMPILED)
			).toThrowError(/API_RATE_LIMIT_PER_MINUTE/);
		}
	});

	// Past 1,000 per second the contended `rate_limit` row is the limit, not the setting.
	it('refuses a budget above the ceiling the limiter can serve', () => {
		expect(parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: '60000' }, COMPILED)).toBeTruthy();
		expect(() =>
			parseConfig({ ...valid, API_RATE_LIMIT_PER_MINUTE: '60001' }, COMPILED)
		).toThrowError(/API_RATE_LIMIT_PER_MINUTE/);
	});
});

describe('egress configuration', () => {
	it('is off by default', () => {
		const config = parseConfig(valid, COMPILED);
		expect(config.egress).toEqual({
			enabled: false,
			signingKey: undefined,
			allow: [],
			channels: { slack: undefined, teams: undefined }
		});
	});

	it('reads the credentials of the chat services, all of Teams’ or none', () => {
		const id = '3f4a9c2e-0000-4000-8000-000000000001';
		const teams = { TEAMS_APP_ID: id, TEAMS_APP_SECRET: 'shh', TEAMS_TENANT_ID: id };

		expect(
			parseConfig({ ...valid, ...teams, SLACK_BOT_TOKEN: 'xoxb-1' }, COMPILED).egress.channels
		).toEqual({
			slack: { botToken: 'xoxb-1' },
			teams: { appId: id, appSecret: 'shh', tenantId: id }
		});
		expect(() => parseConfig({ ...valid, TEAMS_APP_SECRET: 'shh' }, COMPILED)).toThrowError(
			/TEAMS_APP_ID/
		);
		for (const token of ['xoxp-1', 'xoxb-1\n', 'xoxb-1 2']) {
			expect(() => parseConfig({ ...valid, SLACK_BOT_TOKEN: token }, COMPILED)).toThrowError(
				/SLACK_BOT_TOKEN/
			);
		}
	});

	it('reads the three variables', () => {
		const config = parseConfig(
			{
				...valid,
				EVENT_EGRESS_ENABLED: 'true',
				EVENT_SIGNING_KEY: 'k'.repeat(32),
				EVENT_EGRESS_ALLOW: 'n8n:5678,10.1.0.0/16'
			},
			COMPILED
		);

		expect(config.egress.enabled).toBe(true);
		expect(config.egress.signingKey).toBe('k'.repeat(32));
		expect(config.egress.allow).toEqual([
			{ kind: 'host', host: 'n8n', port: 5678 },
			{ kind: 'cidr', cidr: '10.1.0.0/16' }
		]);
	});

	it('refuses to boot on a malformed allowlist entry', () => {
		expect(() => parseConfig({ ...valid, EVENT_EGRESS_ALLOW: '10.1.0.0/40' }, COMPILED)).toThrow(
			/EVENT_EGRESS_ALLOW/
		);
	});

	it('treats a blank switch as off rather than refusing to boot', () => {
		expect(parseConfig({ ...valid, EVENT_EGRESS_ENABLED: '' }, COMPILED).egress.enabled).toBe(
			false
		);
	});

	it('refuses a switch that is neither true nor false', () => {
		expect(() => parseConfig({ ...valid, EVENT_EGRESS_ENABLED: '1' }, COMPILED)).toThrowError(
			/EVENT_EGRESS_ENABLED/
		);
	});

	it('refuses a signing key shorter than 32 characters', () => {
		expect(() => parseConfig({ ...valid, EVENT_SIGNING_KEY: 'short' }, COMPILED)).toThrowError(
			/EVENT_SIGNING_KEY/
		);
	});
});

describe('audit sink configuration', () => {
	it('defaults the audit sink to off', () => {
		expect(parseConfig(valid, COMPILED).auditSink.enabled).toBe(false);
	});

	it('refuses to boot when the sink is enabled with no destination', () => {
		expect(() => parseConfig({ ...valid, AUDIT_SINK_ENABLED: 'true' }, COMPILED)).toThrow(
			/no sink is configured/i
		);
	});

	it('refuses partial S3 configuration', () => {
		expect(() =>
			parseConfig({ ...valid, AUDIT_SINK_ENABLED: 'true', AUDIT_SINK_S3_BUCKET: 'audit' }, COMPILED)
		).toThrow(/AUDIT_SINK_S3/);
	});

	it('accepts a complete S3 configuration', () => {
		const config = parseConfig(
			{
				...valid,
				AUDIT_SINK_ENABLED: 'true',
				AUDIT_SINK_S3_BUCKET: 'audit',
				AUDIT_SINK_S3_REGION: 'eu-central-1',
				AUDIT_SINK_S3_ACCESS_KEY_ID: 'k',
				AUDIT_SINK_S3_SECRET_ACCESS_KEY: 's'
			},
			COMPILED
		);

		expect(config.auditSink.s3?.bucket).toBe('audit');
		expect(config.auditSink.batchRows).toBe(1000);
		expect(config.auditSink.maxAgeMs).toBe(15 * 60_000);
	});
});

describe('S3 storage', () => {
	const s3 = {
		STORAGE_S3_BUCKET: 'docs',
		STORAGE_S3_REGION: 'eu-central-1',
		STORAGE_S3_ACCESS_KEY_ID: 'k',
		STORAGE_S3_SECRET_ACCESS_KEY: 's'
	};

	it('leaves storage local when no bucket is set', () => {
		expect(parseConfig(valid, COMPILED).storageS3).toBeUndefined();
	});

	it('accepts a complete configuration', () => {
		expect(parseConfig({ ...valid, ...s3 }, COMPILED).storageS3).toEqual({
			bucket: 'docs',
			region: 'eu-central-1',
			endpoint: undefined,
			accessKeyId: 'k',
			secretAccessKey: 's',
			prefix: undefined
		});
	});

	it('refuses a partial configuration', () => {
		expect(() => parseConfig({ ...valid, STORAGE_S3_BUCKET: 'docs' }, COMPILED)).toThrow(
			/STORAGE_S3_/
		);
	});

	it('refuses an endpoint that is not a URL', () => {
		expect(() =>
			parseConfig({ ...valid, ...s3, STORAGE_S3_ENDPOINT: 'minio:9000' }, COMPILED)
		).toThrow(/STORAGE_S3_ENDPOINT/);
	});

	it('trims slashes from the prefix', () => {
		const config = parseConfig({ ...valid, ...s3, STORAGE_S3_PREFIX: '/trust/center/' }, COMPILED);
		expect(config.storageS3?.prefix).toBe('trust/center');
	});

	it('treats a prefix of only slashes as no prefix', () => {
		const config = parseConfig({ ...valid, ...s3, STORAGE_S3_PREFIX: '//' }, COMPILED);
		expect(config.storageS3?.prefix).toBeUndefined();
	});

	it.each(['a/../b', './a', 'a//b', 'a?b', 'a#b', 'a b', 'ä'])(
		'refuses the prefix %j',
		(prefix) => {
			expect(() => parseConfig({ ...valid, ...s3, STORAGE_S3_PREFIX: prefix }, COMPILED)).toThrow(
				/STORAGE_S3_PREFIX/
			);
		}
	);

	it('accepts a prefix of plain key characters', () => {
		const config = parseConfig(
			{ ...valid, ...s3, STORAGE_S3_PREFIX: 'Trust_Center/v1.0-docs' },
			COMPILED
		);
		expect(config.storageS3?.prefix).toBe('Trust_Center/v1.0-docs');
	});

	it.each([
		['STORAGE_S3_ENDPOINT', 'https://s3.example.com'],
		['STORAGE_S3_PREFIX', 'trust']
	])('refuses %s without a bucket rather than storing locally', (name, value) => {
		expect(() => parseConfig({ ...valid, [name]: value }, COMPILED)).toThrow(/STORAGE_S3_BUCKET/);
	});
});

describe('settings read from files', () => {
	const files: Record<string, string> = {
		'/run/secrets/oidc': 'from-a-file\n',
		'/run/secrets/db': 'postgres://tc:from-a-file@db:5432/tc'
	};
	const read = (path: string): string => {
		const content = files[path];
		if (content === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
		return content;
	};
	const withoutSecrets: Record<string, string | undefined> = {
		...valid,
		OIDC_CLIENT_SECRET: undefined,
		DATABASE_URL: undefined
	};

	it('reads NAME_FILE into NAME, dropping the trailing newline', () => {
		const config = parseConfig(
			{
				...withoutSecrets,
				OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc',
				DATABASE_URL_FILE: '/run/secrets/db'
			},
			COMPILED,
			read
		);
		expect(config.oidc.clientSecret).toBe('from-a-file');
		expect(config.databaseUrl).toBe('postgres://tc:from-a-file@db:5432/tc');
	});

	it('refuses a setting given both ways', () => {
		expect(() =>
			parseConfig({ ...valid, OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc' }, COMPILED, read)
		).toThrow('Set OIDC_CLIENT_SECRET or OIDC_CLIENT_SECRET_FILE, not both');
	});

	it('names the path and the code of a file it cannot read', () => {
		expect(() =>
			parseConfig(
				{ ...withoutSecrets, DATABASE_URL: valid.DATABASE_URL, OIDC_CLIENT_SECRET_FILE: '/nope' },
				COMPILED,
				read
			)
		).toThrow('OIDC_CLIENT_SECRET_FILE: cannot read /nope (ENOENT)');
	});

	it('ignores a _FILE variable for a name it does not read', () => {
		expect(() => parseConfig({ ...valid, SSL_CERT_FILE: '/nope' }, COMPILED, read)).not.toThrow();
	});
});

describe('GOOGLE_FONTS_ENABLED', () => {
	it('is on unless set, unlike the switches that serve paths', () => {
		expect(parseConfig(valid, COMPILED).googleFonts.enabled).toBe(true);
		expect(parseConfig({ ...valid, GOOGLE_FONTS_ENABLED: '' }, COMPILED).googleFonts.enabled).toBe(
			true
		);
	});

	it('turns the picker off with false and refuses anything but true or false', () => {
		expect(
			parseConfig({ ...valid, GOOGLE_FONTS_ENABLED: 'false' }, COMPILED).googleFonts.enabled
		).toBe(false);
		expect(() => parseConfig({ ...valid, GOOGLE_FONTS_ENABLED: 'no' }, COMPILED)).toThrow(
			/GOOGLE_FONTS_ENABLED/
		);
	});
});

describe('the client address settings', () => {
	const parse = (env: Record<string, string | undefined>) => () =>
		parseConfig({ ...valid, ...env }, COMPILED);

	it.each([
		{},
		{ ADDRESS_HEADER: '' },
		{ ADDRESS_HEADER: 'X-Forwarded-For' },
		{ ADDRESS_HEADER: 'x-forwarded-for', XFF_DEPTH: '1' },
		{ ADDRESS_HEADER: 'X-Forwarded-For', XFF_DEPTH: '12' },
		{ ADDRESS_HEADER: 'X-Forwarded-For', XFF_DEPTH: ' 2 ' },
		{ ADDRESS_HEADER: 'CF-Connecting-IP' }
	])('accepts %j', (env) => {
		expect(parse(env)).not.toThrow();
	});

	it.each(['X-Forwarded-For ', 'X-Forwarded-For, X-Real-IP', 'X-Forwarded-For: 1', '"X-Real-IP"'])(
		'refuses %j, which is no header name',
		(header) => {
			expect(parse({ ADDRESS_HEADER: header })).toThrowError(/ADDRESS_HEADER: must be the name/);
		}
	);

	it.each(['', '0', '-1', 'two', '1.5', '2 proxies'])('refuses a depth of %j', (depth) => {
		expect(parse({ ADDRESS_HEADER: 'X-Forwarded-For', XFF_DEPTH: depth })).toThrowError(
			/XFF_DEPTH: must be a whole number/
		);
	});

	it.each(['', '0', 'two'])('leaves a depth of %j alone where nothing reads it', (depth) => {
		expect(parse({ XFF_DEPTH: depth })).not.toThrow();
		expect(parse({ ADDRESS_HEADER: 'X-Real-IP', XFF_DEPTH: depth })).not.toThrow();
	});

	it('does not read them from a file, as adapter-node would not', () => {
		const read = () => {
			throw new Error('read');
		};
		const env = { ...valid, ADDRESS_HEADER_FILE: '/run/a', XFF_DEPTH_FILE: '/run/b' };
		expect(() => parseConfig(env, COMPILED, read)).not.toThrow();
	});
});

describe('PROTOCOL_HEADER', () => {
	it.each(['', 'X-Forwarded-Proto'])('accepts %j', (header) => {
		expect(() => parseConfig({ ...valid, PROTOCOL_HEADER: header }, COMPILED)).not.toThrow();
	});

	it.each(['X-Forwarded-Proto ', 'X-Forwarded-Proto: https'])('refuses %j', (header) => {
		expect(() => parseConfig({ ...valid, PROTOCOL_HEADER: header }, COMPILED)).toThrowError(
			/PROTOCOL_HEADER: must be the name/
		);
	});
});

describe.each([
	['RUN_MIGRATIONS', 'runMigrations'],
	['RUN_JOBS', 'runJobs']
] as const)('%s', (name, key) => {
	it('is on unless it is false', () => {
		expect(parseConfig(valid, COMPILED)[key]).toBe(true);
		expect(parseConfig({ ...valid, [name]: '' }, COMPILED)[key]).toBe(true);
		expect(parseConfig({ ...valid, [name]: 'true' }, COMPILED)[key]).toBe(true);
		expect(parseConfig({ ...valid, [name]: 'false' }, COMPILED)[key]).toBe(false);
	});

	it.each(['False', '0', 'no'])('refuses %j, which would leave it on', (value) => {
		expect(() => parseConfig({ ...valid, [name]: value }, COMPILED)).toThrowError(
			new RegExp(`${name}: `)
		);
	});
});
