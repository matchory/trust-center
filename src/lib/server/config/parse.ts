import { z } from 'zod';
import { resolveFileVariables } from './files';
import { EgressDestinationRejected, parseAllowList } from '../egress/destination';
import type { AllowEntry } from '../egress/destination';
import { SYSLOG_FACILITIES } from '../auditsink/syslog-message';

/**
 * The sender a deployment gets when it sets none. A placeholder, not an
 * address anybody reads mail from, so the portal never names it to a visitor.
 */
export const DEFAULT_MAIL_FROM = 'trust-center@localhost';

/**
 * A `.env` conventionally spells "unset" as `KEY=`, which reaches us as an empty
 * string rather than as undefined — and `.optional()` accepts only the latter.
 * Without this, copying .env.example verbatim produces a deployment that
 * refuses to boot on a variable the operator deliberately left blank.
 */
function blankAsUndefined<T extends z.ZodTypeAny>(schema: T) {
	return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

/**
 * A PEM block is multi-line and a `docker run -e` argument is not, so an
 * operator's only way to pass one is `\n` escapes. A value that already
 * contains real newlines passes through untouched (decision D9).
 */
const pemText = (schema: z.ZodString) => schema.transform((value) => value.replace(/\\n/g, '\n'));

/**
 * `tls://` and `tls:///path` are both syntactically valid URLs with an empty
 * `hostname`, and `net.connect` treats a falsy host as `localhost` — so a
 * missing host would boot a "configured" sink that quietly talks to itself
 * rather than refusing to boot like every other malformed setting here.
 * `z.url()` admits it — a host-less URL is syntactically valid — so this runs
 * after it and is earned rather than defensive. The catch returns true so a
 * string that is not a URL at all reports only that, once.
 */
function hasHost(value: string): boolean {
	try {
		return new URL(value).hostname !== '';
	} catch {
		return true;
	}
}

// The id is word characters and a hyphen only: a dot, a percent-escape, an `@`
// or a colon could each make the discovery URL built from it point elsewhere.
const ISSUER_PATTERN = /^https:\/\/identity\.anthropic\.com\/issuers\/[A-Za-z0-9_-]+$/;
const EMAIL_DOMAIN_PATTERN = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * A list an operator writes as `a, b` or `a b`. Both separators, because an
 * env file is edited by hand and either habit is reasonable.
 */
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

/**
 * `parseAllowList` reports a malformed entry by throwing, which is right for
 * its own callers but would escape zod as an unhandled error rather than
 * becoming the named boot-time refusal every other setting gets. Turned into
 * an issue here so `EVENT_EGRESS_ALLOW=10.1.0.0/40` fails the same way
 * `BASE_URL=nonsense` does.
 */
function parseAllowListOrIssue(raw: string, ctx: z.RefinementCtx): AllowEntry[] | typeof z.NEVER {
	try {
		return parseAllowList(raw);
	} catch (cause) {
		if (!(cause instanceof EgressDestinationRejected)) throw cause;
		ctx.addIssue({ code: 'custom', message: cause.message });
		return z.NEVER;
	}
}

/**
 * The schema's first boolean. `z.enum` rather than a truthiness check, so
 * `EVENT_EGRESS_ENABLED=1` refuses to boot instead of silently reading as
 * off — the same discipline the OTEL variables get, and this is the switch
 * that answers "does this deployment call out at all".
 *
 * RUN_JOBS and RUN_MIGRATIONS deliberately stay outside this schema: they are
 * read in hooks.server.ts's `init` to decide whether to *start* the subsystems
 * that own config, so they are consulted before this parse runs.
 */
const booleanFlag = z.preprocess(
	(value) => (value === '' || value === undefined ? 'false' : value),
	z.enum(['true', 'false']).transform((value) => value === 'true')
);

/**
 * `k=v,k=v`, split on the *first* `=` only — an OTLP bearer token is a header
 * value that can itself contain `=`, and splitting on every one would truncate
 * it into a credential that fails authentication with no error here.
 *
 * Parsing and validation are one chain in the schema below rather than a parse
 * here and a separate refine there: as two readings of the same string they
 * disagreed at the edges — the refine rejected a trailing comma this skips, and
 * neither rejected an empty key, so `=v` produced a `{'': 'v'}` header the
 * exporter cannot send. This is where the collector credential lives, so the
 * disagreement is made unrepresentable rather than kept in step by hand.
 */
function otlpHeaderEntries(raw: string): [string, string][] {
	return raw
		.split(',')
		.map((pair) => pair.trim())
		.filter((pair) => pair.length > 0)
		.map((pair): [string, string] => {
			const split = pair.indexOf('=');
			// No `=` at all leaves the key empty, which is exactly the state the
			// refine rejects — so a malformed entry fails validation rather than
			// being silently reshaped into a header.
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

/**
 * Object storage for uploads, in place of `STORAGE_DIR`. The same shape as the
 * audit sink's S3 settings, so an operator configures both the same way.
 */
export interface S3StorageConfig {
	bucket: string;
	region: string;
	endpoint: string | undefined;
	accessKeyId: string;
	secretAccessKey: string;
	/** Without leading or trailing slashes, so a key never gains an empty segment. */
	prefix: string | undefined;
}

export interface AppConfig {
	databaseUrl: string;
	baseUrl: string;
	/** The locales this deployment serves. Always a subset of the compiled catalogs. */
	locales: readonly string[];
	defaultLocale: string;
	storageDir: string;
	/** Set when STORAGE_S3_BUCKET is; uploads then go to the bucket, not to `storageDir`. */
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
	/** Directory holding the four faces the record PDF and the watermark embed. */
	ndaFontDir: string;
	/**
	 * Authenticated `/api/v2` calls one API client or agent connection may make
	 * per minute, the activity feed and facts included. One `rate_limit` row
	 * each, not per deployment (inbound API spec §3.6).
	 */
	apiRateLimitPerMinute: number;
	/** The REST API at `/api/v2`; `enabled` gates it and its resource metadata. */
	api: { enabled: boolean };
	/** SCIM provisioning at `/auth/scim`; off, its paths answer 404. */
	scim: { enabled: boolean };
	/**
	 * The branding page's Google Fonts picker, which has this server fetch the
	 * family list and a chosen family's files from Google. Off, the server
	 * makes no request to Google and the page offers upload only.
	 */
	googleFonts: { enabled: boolean };
	/** Agents through OAuth and MCP; `enabled` gates `/mcp` and its resource metadata. */
	mcp: {
		enabled: boolean;
		agentSignInMaxAgeDays: number;
		/** MCP calls one grant may make per minute. */
		rateLimitPerMinute: number;
		/** Claude assertion issuers the operator trusts, exactly as written. */
		trustedIssuers: string[];
		/** Email domains (lowercased) a trusted issuer's assertion may name. */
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
		/**
		 * The claim SCIM's `userName` is matched against (`scim/users.ts`). Not
		 * `sub`: Entra issues a per-application `sub` that its SCIM client never
		 * sends, whereas both Entra and Okta send the sign-in name as `userName`
		 * and release it as `preferred_username`.
		 */
		usernameClaim: string;
		/** Space-separated, as the authorization request sends it. */
		scopes: string;
		adminGroup: string;
		approverGroup: string | undefined;
		contributorGroup: string | undefined;
	};
	/** Off unless `endpoint` is set. */
	telemetry: {
		endpoint: string | undefined;
		serviceName: string;
		headers: Record<string, string>;
		sampleRatio: number;
	};
	egress: {
		enabled: boolean;
		signingKey: string | undefined;
		/** `EVENT_EGRESS_ALLOW`, parsed. Empty means no allowance was configured. */
		allow: readonly AllowEntry[];
	};
	/** Subsystem B: ships the audit log off-box in batches. Off by default (spec §11). */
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
					/** RFC 5424's HOSTNAME, derived from BASE_URL. Here rather than at
					 * the call sites for the reason `port` is: it is derived from other
					 * settings, not asked of the operator. */
					hostname: string;
			  }
			| undefined;
	};
}

/**
 * `compiledLocales` is a parameter rather than an import so this module stays
 * free of Paraglide's generated runtime, and a test can hand it any set of
 * locales. `src/lib/server/config/index.ts` supplies the real value.
 */
function buildSchema(compiledLocales: readonly string[]) {
	return z
		.object({
			DATABASE_URL: z.string().min(1),
			BASE_URL: z.string().url(),
			LOCALES: localeList,
			DEFAULT_LOCALE: z.string().min(1),
			STORAGE_DIR: z.string().min(1).default('./data/storage'),
			STORAGE_S3_BUCKET: blankAsUndefined(z.string().min(1)),
			STORAGE_S3_REGION: blankAsUndefined(z.string().min(1)),
			// http(s) only: `z.string().url()` alone accepts `minio:9000`, reading
			// `minio:` as a scheme, which is the likeliest way to forget one.
			STORAGE_S3_ENDPOINT: blankAsUndefined(
				z
					.string()
					.url()
					.refine((value) => /^https?:\/\//i.test(value), 'must be an http:// or https:// URL')
			),
			STORAGE_S3_ACCESS_KEY_ID: blankAsUndefined(z.string().min(1)),
			STORAGE_S3_SECRET_ACCESS_KEY: blankAsUndefined(z.string().min(1)),
			// Written into the request path as it is. `.` and `..` would be resolved
			// by URL parsing and land objects outside the prefix, and `?` or `#`
			// would end the path, so a segment is limited to plain key characters.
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
			// Only standard scopes by default: Entra ID refuses a sign-in that asks
			// for one it does not define, such as `groups`. Issuers that release
			// group memberships only under a `groups` scope (Authentik, Dex) add it.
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
			// Optional so `pnpm build` and the unit suite keep working with no mail
			// server. getMailer() throws a named error when a send is attempted
			// without it, rather than the application refusing to start.
			SMTP_URL: blankAsUndefined(z.string().url()),
			MAIL_FROM: z.string().min(1).default(DEFAULT_MAIL_FROM),
			MAIL_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
			STAFF_NOTIFICATION_EMAIL: blankAsUndefined(z.string().email()),
			// Standard OTel variable names, read and validated here rather than by
			// the SDK's own environment parsing: a typo'd endpoint must refuse to
			// boot like every other setting, not degrade to silently exporting
			// nothing. Only these four are honoured (spec C3).
			OTEL_EXPORTER_OTLP_ENDPOINT: blankAsUndefined(
				z
					.string()
					.url()
					// Zod's .url() alone accepts non-HTTP schemes like collector: (a valid
					// URL per RFC 3986), so this refine ensures only HTTP or HTTPS endpoints
					// reach the application.
					.refine(
						(url) => url.startsWith('http://') || url.startsWith('https://'),
						'must be an HTTP or HTTPS URL'
					)
					// Normalised here for the same reason BASE_URL is below: the
					// exporters concatenate `/v1/traces` and `/v1/metrics` onto this,
					// so `https://otel.internal:4318/` — the commonest form of this
					// typo, and one the standard SDK tolerates — would export to a
					// double slash and take a 404 from most collectors, silently.
					.transform((url) => url.replace(/\/+$/, ''))
			),
			OTEL_SERVICE_NAME: z.string().min(1).default('trust-center'),
			OTEL_EXPORTER_OTLP_HEADERS: blankAsUndefined(
				z
					.string()
					.min(1)
					.transform(otlpHeaderEntries)
					// At least one, and every key non-empty: a value that parses to
					// nothing (`,`) or to a nameless header (`=v`) is a typo in the one
					// setting that carries the collector credential, and it must refuse
					// to boot rather than authenticate with no header.
					.refine(
						(entries) => entries.length > 0 && entries.every(([key]) => key.length > 0),
						'expected comma-separated key=value pairs'
					)
					.transform((entries) => Object.fromEntries(entries))
			),
			OTEL_TRACES_SAMPLER_ARG: blankAsUndefined(z.coerce.number().min(0).max(1)).default(1),
			// Deploy-time switch. Endpoints live in the database so they can be
			// reconfigured by someone without shell access, and this is what keeps
			// "does this deployment call out, and to where?" answerable from
			// `docker inspect`: the environment answers whether, the database
			// answers where (spec §1.1). Also the kill switch that is not
			// RUN_JOBS=false, which would also stop mail.
			EVENT_EGRESS_ENABLED: booleanFlag,
			// Not blankAsUndefined + min(1): a signing key shorter than 32
			// characters is a weak HMAC key, and the failure is silent.
			EVENT_SIGNING_KEY: blankAsUndefined(z.string().min(32)),
			// Parsed here rather than carried through as a raw string, so a
			// malformed entry refuses to boot like every other setting.
			// `parseAllowList` throws on a bad CIDR, and re-parsing per caller put
			// that throw inside the delivery tick — where it logged every fifteen
			// seconds and delivered nothing — and inside the admin actions, which
			// 500'd the one surface an operator would use to fix it (spec §12).
			//
			// `egress/destination.ts` imports nothing but `node:dns` and
			// `node:net`, so this stays acyclic and this module stays testable
			// under plain Vitest.
			EVENT_EGRESS_ALLOW: blankAsUndefined(z.string().min(1).transform(parseAllowListOrIssue)),
			// Subsystem B's own kill switch (spec §11), independent of A's: a
			// deployment can ship events without ever shipping the audit log, or
			// the reverse.
			AUDIT_SINK_ENABLED: booleanFlag,
			AUDIT_SINK_BATCH_ROWS: z.coerce.number().int().positive().default(1000),
			// Minutes, not milliseconds: an operator reads and edits this value,
			// and the mapping below is the one place it becomes ms.
			AUDIT_SINK_BATCH_MAX_AGE: z.coerce.number().int().positive().default(15),
			AUDIT_SINK_BATCH_MAX_BYTES: z.coerce
				.number()
				.int()
				.positive()
				.default(8 * 1024 * 1024),
			// Hours, for the same reason AUDIT_SINK_BATCH_MAX_AGE is minutes.
			AUDIT_SINK_ATTEST_INTERVAL: z.coerce.number().int().positive().default(24),
			AUDIT_SINK_S3_BUCKET: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_REGION: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_ENDPOINT: blankAsUndefined(z.string().url()),
			AUDIT_SINK_S3_ACCESS_KEY_ID: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_SECRET_ACCESS_KEY: blankAsUndefined(z.string().min(1)),
			AUDIT_SINK_S3_PREFIX: blankAsUndefined(z.string().min(1)),
			// `tls://host:6514` or `tcp://host:514`. UDP is absent by construction
			// rather than rejected by a rule, because silent loss disqualifies a
			// compliance record and there must be no variable that re-enables it
			// (spec §5.3).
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
			// 8 KiB, matching rsyslog's default. A row above it fails the batch
			// rather than being truncated: a truncated row can never reproduce
			// its digest (spec §5.3).
			AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES: blankAsUndefined(
				z.coerce.number().int().positive()
			).default(8192),
			// Subsystem D's published budget, now a setting rather than a
			// release (backlog `RATE-GUESS`). The whole integration story is
			// "the operator runs their own automation beside it", so a number
			// only we can change is a support ticket.
			//
			// Bounded at both ends on purpose. 0 is not "off" — it is an API
			// that 429s every authenticated call — and there is deliberately no
			// value that disables the limiter. The 60,000 ceiling is 1,000/s per
			// token, at the top of the 350–1,550/s one contended `rate_limit`
			// row sustained under measurement (inbound API spec §3.6): past
			// that the row is the queue rather than the setting, so a larger
			// number is a typo rather than a policy.
			//
			// blankAsUndefined + .default, like OTEL_TRACES_SAMPLER_ARG: a `.env`
			// spells "unset" as `KEY=`, and reading that as 0 would be the one
			// misconfiguration that takes the API down silently.
			API_RATE_LIMIT_PER_MINUTE: blankAsUndefined(
				z.coerce.number().int().min(1).max(60_000)
			).default(120),
			// Agents through OAuth and MCP (operations spec §Identity and OAuth).
			// Off by default: a deployment that never connects an agent serves no
			// OAuth endpoint at all.
			MCP_ENABLED: booleanFlag,
			// The REST API at /api/v2. Off by default, and independent of
			// MCP_ENABLED: each switch governs its own paths, and the OAuth
			// endpoints answer when either is on.
			API_ENABLED: booleanFlag,
			// SCIM provisioning at /auth/scim, part of sign-in and no part of the
			// API, so neither switch above reaches it.
			SCIM_ENABLED: booleanFlag,
			// On by default, unlike the switches above: it serves nothing, and only
			// the console's branding page ever asks Google for anything. Off for a
			// deployment whose server must not reach out at all.
			GOOGLE_FONTS_ENABLED: z.preprocess(
				(value) => (value === '' || value === undefined ? 'true' : value),
				z.enum(['true', 'false']).transform((value) => value === 'true')
			),
			// How long an agent outlives its person's last sign-in. A refresh past
			// it is refused, so a demotion or removal at the IdP reaches the agent
			// within this window even without SCIM.
			AGENT_SIGNIN_MAX_AGE_DAYS: blankAsUndefined(z.coerce.number().int().min(1).max(90)).default(
				7
			),
			MCP_RATE_LIMIT_PER_MINUTE: blankAsUndefined(
				z.coerce.number().int().min(1).max(60_000)
			).default(120),
			// Claude auto-connect (enterprise-managed auth spec, Decision 3). Validated
			// always, but they take effect only with MCP_ENABLED or API_ENABLED. An issuer
			// is an exact string, never a pattern: trusting one is trusting everything it
			// signs for an allowed domain.
			AGENT_TRUSTED_ISSUERS: blankAsUndefined(
				listOf(ISSUER_PATTERN, 'not a Claude issuer URL')
			).default([]),
			// Lowercased here so the later comparison never has to remember to.
			AGENT_EMAIL_DOMAINS: blankAsUndefined(
				listOf(EMAIL_DOMAIN_PATTERN, 'not a bare domain').transform((domains) =>
					domains.map((domain) => domain.toLowerCase())
				)
			).default([])
		})
		.superRefine((value, ctx) => {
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

			// A trusted issuer vouches for everyone in its Claude organisation,
			// guests and contractors included; the domain list is the only thing
			// that narrows that to colleagues, so trusting one without it is refused.
			if (value.AGENT_TRUSTED_ISSUERS.length > 0 && value.AGENT_EMAIL_DOMAINS.length === 0) {
				ctx.addIssue({
					code: 'custom',
					path: ['AGENT_EMAIL_DOMAINS'],
					message:
						'must name at least one email domain while AGENT_TRUSTED_ISSUERS is set: ' +
						'without it, every address a trusted issuer vouches for would be accepted'
				});
			}

			// b67569e's lesson from EVENT_EGRESS_ALLOW: a malformed setting that
			// boots clean throws inside every tick instead, and 500s the admin
			// page an operator would use to fix it. Both failures below refuse to
			// boot instead.
			const s3Fields = [
				value.AUDIT_SINK_S3_BUCKET,
				value.AUDIT_SINK_S3_REGION,
				value.AUDIT_SINK_S3_ACCESS_KEY_ID,
				value.AUDIT_SINK_S3_SECRET_ACCESS_KEY
			];
			const s3FieldsSet = s3Fields.filter((field) => field !== undefined).length;

			const anySinkConfigured = s3FieldsSet > 0 || value.AUDIT_SINK_SYSLOG_URL !== undefined;

			if (value.AUDIT_SINK_ENABLED && !anySinkConfigured) {
				ctx.addIssue({
					code: 'custom',
					path: ['AUDIT_SINK_ENABLED'],
					message:
						'AUDIT_SINK_ENABLED is true but no sink is configured — set the AUDIT_SINK_S3_* ' +
						'or AUDIT_SINK_SYSLOG_* variables'
				});
			} else if (s3FieldsSet > 0 && s3FieldsSet < s3Fields.length) {
				ctx.addIssue({
					code: 'custom',
					path: ['AUDIT_SINK_S3_BUCKET'],
					message:
						'AUDIT_SINK_S3_BUCKET, AUDIT_SINK_S3_REGION, AUDIT_SINK_S3_ACCESS_KEY_ID and ' +
						'AUDIT_SINK_S3_SECRET_ACCESS_KEY must all be set together, or none at all'
				});
			}

			// The same rule as the audit sink's S3 group: three of the four would
			// boot clean and then fail every upload, so a partial set refuses to boot.
			const storageS3Fields = [
				value.STORAGE_S3_BUCKET,
				value.STORAGE_S3_REGION,
				value.STORAGE_S3_ACCESS_KEY_ID,
				value.STORAGE_S3_SECRET_ACCESS_KEY
			];
			const storageS3FieldsSet = storageS3Fields.filter((field) => field !== undefined).length;

			if (storageS3FieldsSet > 0 && storageS3FieldsSet < storageS3Fields.length) {
				ctx.addIssue({
					code: 'custom',
					path: ['STORAGE_S3_BUCKET'],
					message:
						'STORAGE_S3_BUCKET, STORAGE_S3_REGION, STORAGE_S3_ACCESS_KEY_ID and ' +
						'STORAGE_S3_SECRET_ACCESS_KEY must all be set together, or none at all'
				});
			}

			// Without a bucket these configure nothing, and uploads would go to
			// STORAGE_DIR on a deployment whose operator believes they go elsewhere.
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

			// Half of a mutual-TLS pair is not a weaker configuration, it is a
			// handshake that fails on every tick — the same reasoning the S3
			// group rule above carries.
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

/**
 * Everything the syslog adapter needs, derived here rather than at its call
 * sites: `host`, `port`, `tls` and `hostname` all come from other settings
 * rather than from the operator, and deriving three of them here and the
 * fourth twice elsewhere is how they come to disagree.
 */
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
		// `URL#hostname` keeps the brackets an IPv6 literal is written with
		// (`[::1]`), but `net.connect` does not strip them and fails
		// `getaddrinfo ENOTFOUND [::1]` forever rather than connecting.
		host: url.hostname.replace(/^\[|\]$/g, ''),
		// The scheme's default, because an operator who writes
		// `tls://siem.example.com` means 6514 and should not have to say so.
		port: url.port ? Number(url.port) : tls ? 6514 : 514,
		ca: parsed.AUDIT_SINK_SYSLOG_CA,
		clientCert: parsed.AUDIT_SINK_SYSLOG_CLIENT_CERT,
		clientKey: parsed.AUDIT_SINK_SYSLOG_CLIENT_KEY,
		facility: parsed.AUDIT_SINK_SYSLOG_FACILITY,
		maxMessageBytes: parsed.AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES,
		// The deployment's own host, not os.hostname(): a container id means
		// nothing to the SIEM operator reading the message and changes on every
		// deploy (decision D2).
		hostname: new URL(baseUrl).host
	};
}

export function parseConfig(
	env: Record<string, string | undefined>,
	compiledLocales: readonly string[],
	/** Injected in tests only, for `NAME_FILE` settings. */
	read?: (path: string) => string
): AppConfig {
	const schema = buildSchema(compiledLocales);
	const result = schema.safeParse(resolveFileVariables(env, Object.keys(schema.shape), read));

	if (!result.success) {
		const problems = result.error.issues
			.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
			.sort()
			.join('\n');
		throw new Error(`Invalid environment configuration:\n${problems}`);
	}

	const parsed = result.data;
	// Normalised once here: every consumer concatenates a path onto it
	// (canonical URLs, the sitemap, robots.txt, the OIDC redirect URI), and a
	// trailing slash in the environment would double every one. Held in a const
	// because the syslog settings derive their HOSTNAME from it too.
	const baseUrl = parsed.BASE_URL.replace(/\/+$/, '');

	return {
		databaseUrl: parsed.DATABASE_URL,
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
			allow: parsed.EVENT_EGRESS_ALLOW ?? []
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
