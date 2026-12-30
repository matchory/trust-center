import { z } from 'zod';
import { resolveFileVariables } from './files';
import { EgressDestinationRejected, parseAllowList } from '../egress/destination';
import type { ChannelCredentials } from '../egress/send';
import type { AllowEntry } from '../egress/destination';
import { SYSLOG_FACILITIES } from '../auditsink/syslog-message';

export const DEFAULT_MAIL_FROM = 'trust-center@localhost';

/** `.env` spells "unset" as `KEY=`, an empty string, which `.optional()` alone rejects. */
function blankAsUndefined<T extends z.ZodTypeAny>(schema: T) {
	return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

/** `docker run -e` cannot pass real newlines, so a PEM may arrive with `\n` escapes. */
const pemText = (schema: z.ZodString) => schema.transform((value) => value.replace(/\\n/g, '\n'));

/** `tls://` is a valid URL with an empty host, which `net.connect` would treat as localhost. */
function hasHost(value: string): boolean {
	try {
		return new URL(value).hostname !== '';
	} catch {
		return true;
	}
}

// No dot, percent-escape, `@` or colon: each could point the discovery URL elsewhere.
const ISSUER_PATTERN = /^https:\/\/identity\.anthropic\.com\/issuers\/[A-Za-z0-9_-]+$/;
const EMAIL_DOMAIN_PATTERN = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

function listOf(pattern: RegExp, what: string) {
	return z.string().transform((raw, ctx) => {
		const items = raw.split(/[\s,]+/).filter((item) => item !== '');

		for (const item of items) {
			if (!pattern.test(item)) {
				ctx.addIssue({ code: 'custom', message: `${what}: ${item}` });
				return z.NEVER;
			}
		}

		return items;
	});
}

/** Turned into an issue, as a throw would escape zod. */
function parseAllowListOrIssue(raw: string, ctx: z.RefinementCtx): AllowEntry[] | typeof z.NEVER {
	try {
		return parseAllowList(raw);
	} catch (cause) {
		if (!(cause instanceof EgressDestinationRejected)) throw cause;
		ctx.addIssue({ code: 'custom', message: cause.message });
		return z.NEVER;
	}
}

/** An enum, so `EVENT_EGRESS_ENABLED=1` refuses to boot instead of reading as off. */
const flag = (unset: 'true' | 'false') =>
	z.preprocess(
		(value) => (value === '' || value === undefined ? unset : value),
		z.enum(['true', 'false']).transform((value) => value === 'true')
	);
const booleanFlag = flag('false');

/** Split on the first `=` only: a bearer token can contain more. */
function otlpHeaderEntries(raw: string): [string, string][] {
	return raw
		.split(',')
		.map((pair) => pair.trim())
		.filter((pair) => pair.length > 0)
		.map((pair): [string, string] => {
			const split = pair.indexOf('=');
			if (split < 0) return ['', ''];

			return [pair.slice(0, split).trim(), pair.slice(split + 1).trim()];
		});
}

const localeList = z
	.string()
	.min(1)
	.transform((value) =>
		value
			.split(',')
			.map((entry) => entry.trim())
			.filter((entry) => entry.length > 0)
	);

export interface S3StorageConfig {
	bucket: string;
	region: string;
	endpoint: string | undefined;
	accessKeyId: string;
	secretAccessKey: string;
	prefix: string | undefined;
}

export interface AppConfig {
	databaseUrl: string;
	/** Connections in the request and job pool; the job locks hold one more of their own. */
	databasePoolMax: number;
	runMigrations: boolean;
	runJobs: boolean;
	baseUrl: string;
	locales: readonly string[];
	defaultLocale: string;
	storageDir: string;
	storageS3: S3StorageConfig | undefined;
	maxUploadBytes: number;
	maxPdfPages: number;
	mailRetentionDays: number;
	sessionTtlHours: number;
	requesterSessionTtlHours: number;
	magicLinkTtlMinutes: number;
	accessGrantDefaultDays: number;
	accessGrantReminderDays: number;
	ndaAcceptanceDueDays: number;
	ndaFontDir: string;
	apiRateLimitPerMinute: number;
	api: { enabled: boolean };
	scim: { enabled: boolean };
	/** Off, this server makes no request to Google. */
	googleFonts: { enabled: boolean };
	mcp: {
		enabled: boolean;
		agentSignInMaxAgeDays: number;
		rateLimitPerMinute: number;
		trustedIssuers: string[];
		emailDomains: string[];
	};
	mail: {
		smtpUrl: string | undefined;
		from: string;
		staffNotificationEmail: string | undefined;
	};
	oidc: {
		issuer: string;
		clientId: string;
		clientSecret: string;
		groupsClaim: string;
		/** Not `sub`: Entra's is per application, and its SCIM client never sends it. */
		usernameClaim: string;
		scopes: string;
		adminGroup: string;
		approverGroup: string | undefined;
		contributorGroup: string | undefined;
	};
	telemetry: {
		endpoint: string | undefined;
		serviceName: string;
		headers: Record<string, string>;
		sampleRatio: number;
	};
	egress: {
		enabled: boolean;
		signingKey: string | undefined;
		allow: readonly AllowEntry[];
		channels: ChannelCredentials;
	};
	auditSink: {
		enabled: boolean;
		batchRows: number;
		maxAgeMs: number;
		maxBytes: number;
		attestIntervalMs: number;
		s3:
			| {
					bucket: string;
					region: string;
					endpoint: string | undefined;
					accessKeyId: string;
					secretAccessKey: string;
					prefix: string | undefined;
			  }
			| undefined;
		syslog:
			| {
					tls: boolean;
					host: string;
					port: number;
					ca: string | undefined;
					clientCert: string | undefined;
					clientKey: string | undefined;
					facility: string;
					maxMessageBytes: number;
					hostname: string;
			  }
			| undefined;
	};
}

/** Only checked here: adapter-node reads them from the environment itself, and never from a `_FILE`. */
const ADAPTER_SETTINGS: ReadonlySet<string> = new Set([
	'ADDRESS_HEADER',
	'XFF_DEPTH',
	'PROTOCOL_HEADER'
]);

const headerName = (example: string) =>
	z
		.string()
		.regex(/^[\w!#$%&'*+.^`|~-]*$/, `must be the name of one header, such as ${example}`)
		.optional();

/** A parameter, so this module does not import Paraglide's generated runtime. */
function buildSchema(compiledLocales: readonly string[]) {
	return z
		.object({
			DATABASE_URL: z.string().min(1),
			DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
			BASE_URL: z.string().url(),
			LOCALES: localeList,
			DEFAULT_LOCALE: z.string().min(1),
			STORAGE_DIR: z.string().min(1).default('./data/storage'),
			STORAGE_S3_BUCKET: blankAsUndefined(z.string().min(1)),
			STORAGE_S3_REGION: blankAsUndefined(z.string().min(1)),
			// `z.string().url()` alone accepts `minio:9000`, reading `minio:` as the scheme.
			STORAGE_S3_ENDPOINT: blankAsUndefined(
				z
					.string()
					.url()
					.refine((value) => /^https?:\/\//i.test(value), 'must be an http:// or https:// URL')
			),
			STORAGE_S3_ACCESS_KEY_ID: blankAsUndefined(z.string().min(1)),
			STORAGE_S3_SECRET_ACCESS_KEY: blankAsUndefined(z.string().min(1)),
			// `.` and `..` would escape the prefix once the URL is parsed; `?` or `#` would end the path.
			STORAGE_S3_PREFIX: blankAsUndefined(
				z
					.string()
					.min(1)
					.refine(
						(value) =>
							value
								.replace(/^\/+|\/+$/g, '')
								.split('/')
								.every(
									(segment, _, all) =>
										(all.length === 1 && segment === '') ||
										(/^[A-Za-z0-9._-]+$/.test(segment) && segment !== '.' && segment !== '..')
								),
						'must be path segments of letters, digits, `.`, `_` and `-`, separated by `/`'
					)
			),
			MAX_UPLOAD_MB: z.coerce.number().int().positive().default(25),
			MAX_PDF_PAGES: z.coerce.number().int().positive().default(1000),
			OIDC_ISSUER: z.string().url(),
			OIDC_CLIENT_ID: z.string().min(1),
			OIDC_CLIENT_SECRET: z.string().min(1),
			OIDC_ADMIN_GROUP: z.string().min(1),
			OIDC_APPROVER_GROUP: blankAsUndefined(z.string().min(1)),
			OIDC_CONTRIBUTOR_GROUP: blankAsUndefined(z.string().min(1)),
			OIDC_GROUPS_CLAIM: z.string().min(1).default('groups'),
			OIDC_USERNAME_CLAIM: z.string().min(1).default('preferred_username'),
			// Entra ID refuses a sign-in that asks for a scope it does not define, such as `groups`.
			OIDC_SCOPES: z
				.string()
				.default('openid email profile')
				.transform((value) => value.trim().split(/\s+/).join(' '))
				.refine((value) => value.split(' ').includes('openid'), {
					message: 'must include "openid", or the IdP issues no ID token'
				}),
			SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
			REQUESTER_SESSION_TTL_HOURS: z.coerce.number().int().positive().default(72),
			MAGIC_LINK_TTL_MINUTES: z.coerce.number().int().positive().default(30),
			ACCESS_GRANT_DEFAULT_DAYS: z.coerce.number().int().positive().default(90),
			ACCESS_GRANT_REMINDER_DAYS: z.coerce.number().int().positive().default(7),
			NDA_ACCEPTANCE_DUE_DAYS: z.coerce.number().int().positive().default(14),
			NDA_FONT_DIR: z.string().min(1).default('./assets/fonts'),
			SMTP_URL: blankAsUndefined(z.string().url()),
			MAIL_FROM: z.string().min(1).default(DEFAULT_MAIL_FROM),
			MAIL_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
			STAFF_NOTIFICATION_EMAIL: blankAsUndefined(z.string().email()),
			OTEL_EXPORTER_OTLP_ENDPOINT: blankAsUndefined(
				z
					.string()
					.url()
					// `.url()` alone accepts `collector:4318`, reading `collector:` as the scheme.
					.refine(
						(url) => url.startsWith('http://') || url.startsWith('https://'),
						'must be an HTTP or HTTPS URL'
					)
					// The exporters append `/v1/traces`; most collectors answer 404 to a double slash.
					.transform((url) => url.replace(/\/+$/, ''))
			),
			OTEL_SERVICE_NAME: z.string().min(1).default('trust-center'),
			OTEL_EXPORTER_OTLP_HEADERS: blankAsUndefined(
				z
					.string()
					.min(1)
					.transform(otlpHeaderEntries)
					.refine(
						(entries) => entries.length > 0 && entries.every(([key]) => key.length > 0),
						'expected comma-separated key=value pairs'
					)
					.transform((entries) => Object.fromEntries(entries))
			),
			OTEL_TRACES_SAMPLER_ARG: blankAsUndefined(z.coerce.number().min(0).max(1)).default(1),
			EVENT_EGRESS_ENABLED: booleanFlag,
			// A shorter key is a weak HMAC key, and nothing else would report it.
			EVENT_SIGNING_KEY: blankAsUndefined(z.string().min(32)),
			EVENT_EGRESS_ALLOW: blankAsUndefined(z.string().min(1).transform(parseAllowListOrIssue)),
			SLACK_BOT_TOKEN: blankAsUndefined(
				z
					.string()
					.regex(
						/^xoxb-[A-Za-z0-9-]+$/,
						'expected a bot token: xoxb- and then letters, digits and hyphens only'
					)
			),
			// A shorter one is not Slack's, and would make a click easy to forge.
			SLACK_SIGNING_SECRET: blankAsUndefined(z.string().min(32)),
			TEAMS_APP_ID: blankAsUndefined(z.string().uuid()),
			TEAMS_APP_SECRET: blankAsUndefined(z.string().min(1)),
			TEAMS_TENANT_ID: blankAsUndefined(z.string().uuid()),
			AUDIT_SINK_ENABLED: booleanFlag,
			AUDIT_SINK_BATCH_ROWS: z.coerce.number().int().positive().default(1000),
			AUDIT_SINK_BATCH_MAX_AGE: z.coerce.number().int().positive().default(15),
			AUDIT_SINK_BATCH_MAX_BYTES: z.coerce
				.number()
				.int()
				.positive()
				.default(8 * 1024 * 1024),
			AUDIT_SINK_ATTEST_INTERVAL: z.coerce.number().int().positive().default(24),
			AUDIT_SINK_S3_BUCKET: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_REGION: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_ENDPOINT: blankAsUndefined(z.string().url()),
			AUDIT_SINK_S3_ACCESS_KEY_ID: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_SECRET_ACCESS_KEY: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_PREFIX: blankAsUndefined(z.string().min(1)),
			// UDP is unsupported on purpose: an audit log must not be lost silently.
			AUDIT_SINK_SYSLOG_URL: blankAsUndefined(
				z
					.url({
						protocol: /^(tls|tcp)$/,
						error: 'AUDIT_SINK_SYSLOG_URL must be a tls:// or tcp:// URL — UDP is not supported'
					})
					.refine(hasHost, { message: 'AUDIT_SINK_SYSLOG_URL must include a host' })
			),
			AUDIT_SINK_SYSLOG_CA: blankAsUndefined(pemText(z.string().min(1))),
			AUDIT_SINK_SYSLOG_CLIENT_CERT: blankAsUndefined(pemText(z.string().min(1))),
			AUDIT_SINK_SYSLOG_CLIENT_KEY: blankAsUndefined(pemText(z.string().min(1))),
			AUDIT_SINK_SYSLOG_FACILITY: blankAsUndefined(z.enum(SYSLOG_FACILITIES)).default('local0'),
			// A longer row fails the batch, as a truncated one could never match its digest.
			AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES: blankAsUndefined(
				z.coerce.number().int().positive()
			).default(8192),
			// 0 would refuse every call, not disable the limit.
			API_RATE_LIMIT_PER_MINUTE: blankAsUndefined(
				z.coerce.number().int().min(1).max(60_000)
			).default(120),
			MCP_ENABLED: booleanFlag,
			API_ENABLED: booleanFlag,
			SCIM_ENABLED: booleanFlag,
			// On by default, unlike the switches above: it opens no path.
			GOOGLE_FONTS_ENABLED: flag('true'),
			RUN_MIGRATIONS: flag('true'),
			RUN_JOBS: flag('true'),
			AGENT_SIGNIN_MAX_AGE_DAYS: blankAsUndefined(z.coerce.number().int().min(1).max(90)).default(
				7
			),
			MCP_RATE_LIMIT_PER_MINUTE: blankAsUndefined(
				z.coerce.number().int().min(1).max(60_000)
			).default(120),
			AGENT_TRUSTED_ISSUERS: blankAsUndefined(
				listOf(ISSUER_PATTERN, 'not a Claude issuer URL')
			).default([]),
			AGENT_EMAIL_DOMAINS: blankAsUndefined(
				listOf(EMAIL_DOMAIN_PATTERN, 'not a bare domain').transform((domains) =>
					domains.map((domain) => domain.toLowerCase())
				)
			).default([]),
			ADDRESS_HEADER: headerName('X-Forwarded-For'),
			PROTOCOL_HEADER: headerName('X-Forwarded-Proto'),
			XFF_DEPTH: z.string().optional()
		})
		.superRefine((value, ctx) => {
			// A blank one is refused too: adapter-node takes it as a number, not as unset.
			if (
				value.ADDRESS_HEADER?.toLowerCase() === 'x-forwarded-for' &&
				value.XFF_DEPTH !== undefined &&
				!/^\s*0*[1-9]\d*\s*$/.test(value.XFF_DEPTH)
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['XFF_DEPTH'],
					message:
						`must be a whole number of proxies, 1 or more, not "${value.XFF_DEPTH}". ` +
						'Remove the variable for the default of 1'
				});
			}

			const unsupported = value.LOCALES.filter((locale) => !compiledLocales.includes(locale));

			if (unsupported.length > 0) {
				ctx.addIssue({
					code: 'custom',
					path: ['LOCALES'],
					message:
						`no message catalog is compiled for ${unsupported.join(', ')}. ` +
						`This image was built with: ${compiledLocales.join(', ')}. ` +
						`Enabling a new locale is a rebuild: add messages/<locale>.json, list it in ` +
						`project.inlang/settings.json, and build the image again.`
				});
			}

			if (!value.LOCALES.includes(value.DEFAULT_LOCALE)) {
				ctx.addIssue({
					code: 'custom',
					path: ['DEFAULT_LOCALE'],
					message: `"${value.DEFAULT_LOCALE}" is not one of LOCALES (${value.LOCALES.join(', ')})`
				});
			}

			// An issuer also vouches for guests and contractors; only the domains narrow that.
			if (value.AGENT_TRUSTED_ISSUERS.length > 0 && value.AGENT_EMAIL_DOMAINS.length === 0) {
				ctx.addIssue({
					code: 'custom',
					path: ['AGENT_EMAIL_DOMAINS'],
					message:
						'must name at least one email domain while AGENT_TRUSTED_ISSUERS is set: ' +
						'without it, every address a trusted issuer vouches for would be accepted'
				});
			}

			// A partial group would boot and then fail on every tick, so it refuses to boot.
			const allOrNone = (...names: (keyof typeof value & string)[]): boolean => {
				const set = names.filter((name) => value[name] !== undefined).length;
				if (set > 0 && set < names.length) {
					ctx.addIssue({
						code: 'custom',
						path: [names[0]!],
						message:
							`${names.slice(0, -1).join(', ')} and ${names.at(-1)} ` +
							'must all be set together, or none at all'
					});
				}
				return set > 0;
			};

			const anyS3Sink = allOrNone(
				'AUDIT_SINK_S3_BUCKET',
				'AUDIT_SINK_S3_REGION',
				'AUDIT_SINK_S3_ACCESS_KEY_ID',
				'AUDIT_SINK_S3_SECRET_ACCESS_KEY'
			);
			if (value.SLACK_SIGNING_SECRET !== undefined && value.SLACK_BOT_TOKEN === undefined) {
				ctx.addIssue({
					code: 'custom',
					path: ['SLACK_SIGNING_SECRET'],
					message: 'needs SLACK_BOT_TOKEN: without it nothing is posted that could be clicked'
				});
			}
			allOrNone('TEAMS_APP_ID', 'TEAMS_APP_SECRET', 'TEAMS_TENANT_ID');
			allOrNone(
				'STORAGE_S3_BUCKET',
				'STORAGE_S3_REGION',
				'STORAGE_S3_ACCESS_KEY_ID',
				'STORAGE_S3_SECRET_ACCESS_KEY'
			);

			const anySinkConfigured = anyS3Sink || value.AUDIT_SINK_SYSLOG_URL !== undefined;

			if (value.AUDIT_SINK_ENABLED && !anySinkConfigured) {
				ctx.addIssue({
					code: 'custom',
					path: ['AUDIT_SINK_ENABLED'],
					message:
						'AUDIT_SINK_ENABLED is true but no sink is configured — set the AUDIT_SINK_S3_* ' +
						'or AUDIT_SINK_SYSLOG_* variables'
				});
			}

			// Without a bucket these do nothing, and uploads would silently go to STORAGE_DIR.
			if (
				!value.STORAGE_S3_BUCKET &&
				(value.STORAGE_S3_ENDPOINT !== undefined || value.STORAGE_S3_PREFIX !== undefined)
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['STORAGE_S3_BUCKET'],
					message: 'STORAGE_S3_ENDPOINT and STORAGE_S3_PREFIX need STORAGE_S3_BUCKET'
				});
			}

			const clientPair = [value.AUDIT_SINK_SYSLOG_CLIENT_CERT, value.AUDIT_SINK_SYSLOG_CLIENT_KEY];
			const clientPairSet = clientPair.filter((field) => field !== undefined).length;

			if (clientPairSet === 1) {
				ctx.addIssue({
					code: 'custom',
					path: ['AUDIT_SINK_SYSLOG_CLIENT_CERT'],
					message:
						'AUDIT_SINK_SYSLOG_CLIENT_CERT and AUDIT_SINK_SYSLOG_CLIENT_KEY must be set ' +
						'together, or neither'
				});
			}
		});
}

function syslogSettings(
	rawUrl: string,
	baseUrl: string,
	parsed: {
		AUDIT_SINK_SYSLOG_CA?: string;
		AUDIT_SINK_SYSLOG_CLIENT_CERT?: string;
		AUDIT_SINK_SYSLOG_CLIENT_KEY?: string;
		AUDIT_SINK_SYSLOG_FACILITY: string;
		AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES: number;
	}
) {
	const url = new URL(rawUrl);
	const tls = url.protocol === 'tls:';

	return {
		tls,
		// `URL#hostname` keeps an IPv6 literal's brackets, which `net.connect` cannot resolve.
		host: url.hostname.replace(/^\[|\]$/g, ''),
		port: url.port ? Number(url.port) : tls ? 6514 : 514,
		ca: parsed.AUDIT_SINK_SYSLOG_CA,
		clientCert: parsed.AUDIT_SINK_SYSLOG_CLIENT_CERT,
		clientKey: parsed.AUDIT_SINK_SYSLOG_CLIENT_KEY,
		facility: parsed.AUDIT_SINK_SYSLOG_FACILITY,
		maxMessageBytes: parsed.AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES,
		// Not os.hostname(): a container id changes on every deploy.
		hostname: new URL(baseUrl).host
	};
}

export function settingNames(): string[] {
	return Object.keys(buildSchema([]).shape);
}

export function parseConfig(
	env: Record<string, string | undefined>,
	compiledLocales: readonly string[],
	read?: (path: string) => string
): AppConfig {
	const schema = buildSchema(compiledLocales);
	const fromFiles = Object.keys(schema.shape).filter((name) => !ADAPTER_SETTINGS.has(name));
	const result = schema.safeParse(resolveFileVariables(env, fromFiles, read));

	if (!result.success) {
		const problems = result.error.issues
			.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
			.sort()
			.join('\n');
		throw new Error(`Invalid environment configuration:\n${problems}`);
	}

	const parsed = result.data;
	// Consumers append a path to it, so a trailing slash would be doubled.
	const baseUrl = parsed.BASE_URL.replace(/\/+$/, '');

	return {
		databaseUrl: parsed.DATABASE_URL,
		databasePoolMax: parsed.DATABASE_POOL_MAX,
		runMigrations: parsed.RUN_MIGRATIONS,
		runJobs: parsed.RUN_JOBS,
		baseUrl,
		locales: parsed.LOCALES,
		defaultLocale: parsed.DEFAULT_LOCALE,
		storageDir: parsed.STORAGE_DIR,
		storageS3: parsed.STORAGE_S3_BUCKET
			? {
					bucket: parsed.STORAGE_S3_BUCKET,
					region: parsed.STORAGE_S3_REGION!,
					endpoint: parsed.STORAGE_S3_ENDPOINT,
					accessKeyId: parsed.STORAGE_S3_ACCESS_KEY_ID!,
					secretAccessKey: parsed.STORAGE_S3_SECRET_ACCESS_KEY!,
					prefix: parsed.STORAGE_S3_PREFIX?.replace(/^\/+|\/+$/g, '') || undefined
				}
			: undefined,
		maxUploadBytes: parsed.MAX_UPLOAD_MB * 1024 * 1024,
		maxPdfPages: parsed.MAX_PDF_PAGES,
		mailRetentionDays: parsed.MAIL_RETENTION_DAYS,
		sessionTtlHours: parsed.SESSION_TTL_HOURS,
		requesterSessionTtlHours: parsed.REQUESTER_SESSION_TTL_HOURS,
		magicLinkTtlMinutes: parsed.MAGIC_LINK_TTL_MINUTES,
		accessGrantDefaultDays: parsed.ACCESS_GRANT_DEFAULT_DAYS,
		accessGrantReminderDays: parsed.ACCESS_GRANT_REMINDER_DAYS,
		ndaAcceptanceDueDays: parsed.NDA_ACCEPTANCE_DUE_DAYS,
		ndaFontDir: parsed.NDA_FONT_DIR,
		apiRateLimitPerMinute: parsed.API_RATE_LIMIT_PER_MINUTE,
		api: { enabled: parsed.API_ENABLED },
		scim: { enabled: parsed.SCIM_ENABLED },
		googleFonts: { enabled: parsed.GOOGLE_FONTS_ENABLED },
		mcp: {
			enabled: parsed.MCP_ENABLED,
			agentSignInMaxAgeDays: parsed.AGENT_SIGNIN_MAX_AGE_DAYS,
			rateLimitPerMinute: parsed.MCP_RATE_LIMIT_PER_MINUTE,
			trustedIssuers: parsed.AGENT_TRUSTED_ISSUERS,
			emailDomains: parsed.AGENT_EMAIL_DOMAINS
		},
		mail: {
			smtpUrl: parsed.SMTP_URL,
			from: parsed.MAIL_FROM,
			staffNotificationEmail: parsed.STAFF_NOTIFICATION_EMAIL
		},
		oidc: {
			issuer: parsed.OIDC_ISSUER,
			clientId: parsed.OIDC_CLIENT_ID,
			clientSecret: parsed.OIDC_CLIENT_SECRET,
			groupsClaim: parsed.OIDC_GROUPS_CLAIM,
			usernameClaim: parsed.OIDC_USERNAME_CLAIM,
			scopes: parsed.OIDC_SCOPES,
			adminGroup: parsed.OIDC_ADMIN_GROUP,
			approverGroup: parsed.OIDC_APPROVER_GROUP,
			contributorGroup: parsed.OIDC_CONTRIBUTOR_GROUP
		},
		telemetry: {
			endpoint: parsed.OTEL_EXPORTER_OTLP_ENDPOINT,
			serviceName: parsed.OTEL_SERVICE_NAME,
			headers: parsed.OTEL_EXPORTER_OTLP_HEADERS ?? {},
			sampleRatio: parsed.OTEL_TRACES_SAMPLER_ARG
		},
		egress: {
			enabled: parsed.EVENT_EGRESS_ENABLED,
			signingKey: parsed.EVENT_SIGNING_KEY,
			allow: parsed.EVENT_EGRESS_ALLOW ?? [],
			channels: {
				slack: parsed.SLACK_BOT_TOKEN
					? {
							botToken: parsed.SLACK_BOT_TOKEN,
							signingSecret: parsed.SLACK_SIGNING_SECRET
						}
					: undefined,
				teams: parsed.TEAMS_APP_ID
					? {
							appId: parsed.TEAMS_APP_ID,
							appSecret: parsed.TEAMS_APP_SECRET!,
							tenantId: parsed.TEAMS_TENANT_ID!
						}
					: undefined
			}
		},
		auditSink: {
			enabled: parsed.AUDIT_SINK_ENABLED,
			batchRows: parsed.AUDIT_SINK_BATCH_ROWS,
			maxAgeMs: parsed.AUDIT_SINK_BATCH_MAX_AGE * 60_000,
			maxBytes: parsed.AUDIT_SINK_BATCH_MAX_BYTES,
			attestIntervalMs: parsed.AUDIT_SINK_ATTEST_INTERVAL * 60 * 60_000,
			s3: parsed.AUDIT_SINK_S3_BUCKET
				? {
						bucket: parsed.AUDIT_SINK_S3_BUCKET,
						region: parsed.AUDIT_SINK_S3_REGION!,
						endpoint: parsed.AUDIT_SINK_S3_ENDPOINT,
						accessKeyId: parsed.AUDIT_SINK_S3_ACCESS_KEY_ID!,
						secretAccessKey: parsed.AUDIT_SINK_S3_SECRET_ACCESS_KEY!,
						prefix: parsed.AUDIT_SINK_S3_PREFIX
					}
				: undefined,
			syslog: parsed.AUDIT_SINK_SYSLOG_URL
				? syslogSettings(parsed.AUDIT_SINK_SYSLOG_URL, baseUrl, parsed)
				: undefined
		}
	};
}
