import { defineConfig } from '@playwright/test';
import { CLIENT_ADDRESS_HEADER } from './tests/e2e/fixtures';
import { provisionE2eDatabase } from './tests/setup/e2e-db';

const PREVIEW = 'http://localhost:4173';
const ORIGIN_PREVIEW = 'http://localhost:4174';
// One server per agent switch, the other one left unset: a gate that reads the
// wrong switch, or a surface left ungated, shows only on a server where the two
// disagree, and only over HTTP (CLAUDE.md, "A unit test of a rule cannot see
// whether the hook calls it").
const API_ONLY = 'http://localhost:4175';
const MCP_ONLY = 'http://localhost:4176';

// The origin project's server is told it lives here while actually listening on
// ORIGIN_PREVIEW. Under a single-origin run the configured origin and the
// request origin are the same string, so nothing can distinguish a canonical URL
// built from BASE_URL (correct) from one built from the request host (the bug
// fixed in b72f18c). Only a deliberate mismatch can fail that way.
const CONFIGURED_ORIGIN = 'https://trust.example.test';

// Screenshot captures (`@shots`) and the states-sheet check, which needs a dev
// server (`@states`), assert nothing a CI run could act on. They are left out
// of every project below rather than skipped inside it, so a skip in the
// report means a case that should have run. SHOTS or STATES_URL swaps the
// whole project list for the `shots` projects, rather than adding them beside
// the others: a capture applies the fixture theme or needs an empty portal, and
// next to `serial` it would break the one-worker rule those specs rely on.
// `SHOTS=1 pnpm test:e2e`.
const ON_DEMAND = /@shots|@states/;
const onDemand = process.env.SHOTS || process.env.STATES_URL;

// Awaited at config load, on purpose: Playwright interpolates `webServer.env`
// while this module is evaluated, which is before `globalSetup` would run. A
// database provisioned any later could not reach the server under test.
const databaseUrl = await provisionE2eDatabase();

export default defineConfig({
	testDir: 'tests/e2e',
	timeout: 30_000,
	// A `.only` left in a spec would turn CI's run into a run of that one case,
	// and green. Vitest refuses it under CI by default; Playwright must be told.
	forbidOnly: !!process.env.CI,
	globalTeardown: './tests/setup/e2e-db-teardown.ts',
	// Pin the browser's locale so Accept-Language (which resolveLocale()
	// honours at the unprefixed root) is deterministic across machines/CI,
	// rather than depending on the host's LANG/OS locale.
	// `trace` costs nothing on a green run and is the difference between a flake
	// that can be diagnosed and one that can only be re-filed. `AUTH-FLAKE` has
	// been open since phase 4 asking for exactly what a trace holds — the URL the
	// assertion actually received — and three attempts to reproduce it have come
	// back with nothing to read because there was nothing to read.
	use: { baseURL: PREVIEW, locale: 'de-DE', trace: 'retain-on-failure' },

	projects: onDemand
		? [
				// The same split as `serial` and `app`, for the same reason.
				{
					name: 'shots-serial',
					testMatch: /\.serial\.spec\.ts$/,
					grep: ON_DEMAND,
					workers: 1,
					fullyParallel: false
				},
				{
					name: 'shots',
					testIgnore: [/\.serial\.spec\.ts$/],
					grep: ON_DEMAND,
					dependencies: ['shots-serial']
				}
			]
		: [
				// The branding setting and the published portal content are global to the one
				// e2e database. A spec that applies a theme or seeds the portal must not share
				// the run with specs that read or save them: that is how admin-branding's
				// "discard returns the form to what is saved" failed once. These specs run on
				// one worker and before `app`, so a spec needing an empty portal also sees
				// the freshly provisioned database.
				{
					name: 'serial',
					testMatch: /\.serial\.spec\.ts$/,
					grepInvert: ON_DEMAND,
					workers: 1,
					fullyParallel: false
				},
				{
					name: 'app',
					testIgnore: [
						/origin\.spec\.ts$/,
						/\.serial\.spec\.ts$/,
						/api-only\.spec\.ts$/,
						/mcp-only\.spec\.ts$/
					],
					grepInvert: ON_DEMAND,
					dependencies: ['serial']
				},
				{
					name: 'origin',
					testMatch: /origin\.spec\.ts$/,
					use: { baseURL: ORIGIN_PREVIEW, locale: 'de-DE', trace: 'retain-on-failure' }
				},
				{
					name: 'api-only',
					testMatch: /api-only\.spec\.ts$/,
					use: { baseURL: API_ONLY, locale: 'de-DE', trace: 'retain-on-failure' },
					dependencies: ['serial']
				},
				{
					name: 'mcp-only',
					testMatch: /mcp-only\.spec\.ts$/,
					use: { baseURL: MCP_ONLY, locale: 'de-DE', trace: 'retain-on-failure' }
				}
			],

	// Run the server that actually ships — `build/index.js`, the same entry the
	// Dockerfile's CMD names — rather than `vite dev` or `vite preview`. Parity
	// was always the intent; it also makes ADDRESS_HEADER below work at all,
	// since `vite preview` reads the socket address and nothing else.
	webServer: [
		{
			// CI has already run `pnpm build`; rebuilding here doubles the slowest
			// step of the workflow for nothing.
			command: process.env.CI ? 'node build/index.js' : 'pnpm build && node build/index.js',
			url: PREVIEW,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			// BASE_URL matches the port this server listens on, so redirectUri() in
			// src/lib/server/auth/oidc.ts resolves to an origin the dev IdP's client
			// registration accepts (compose.dev.yaml lists both).
			// The caps are lowered so the route's *refusal* is reachable in a test
			// without building a 25 MB, thousand-page fixture. What is under test is
			// how an over-cap upload is handled, not the number itself.
			// EVENT_SIGNING_KEY is set so /admin/settings/integrations' "reveal the
			// derived secret" control is reachable — it is the one place a live
			// HMAC secret can reach a page, so it is worth exercising in a browser.
			// EVENT_EGRESS_ENABLED stays unset and therefore false, so no
			// deployment under test actually calls out.
			// ADDRESS_HEADER makes the client address the one `./tests/e2e/fixtures`
			// mints per test, instead of the one loopback address every worker
			// connects from — which
			// is what gives each case its own bucket in every address-keyed
			// limiter. Deployments set this behind a proxy (docs/self-hosting.md
			// §8); here Playwright is the proxy.
			// ORIGIN, because adapter-node assumes `https` when neither it nor
			// PROTOCOL_HEADER is set — which is right behind a TLS-terminating
			// proxy and wrong here, and would 403 every form POST as a CSRF
			// mismatch against the browser's `http://localhost` Origin.
			// BODY_SIZE_LIMIT mirrors the Dockerfile's 40M rather than taking the
			// adapter's 512K default: the over-size upload case posts more than
			// half a megabyte on purpose, and must reach the route's own refusal
			// rather than the adapter's.
			env: {
				ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
				ORIGIN: PREVIEW,
				PORT: '4173',
				BODY_SIZE_LIMIT: '40M',
				BASE_URL: PREVIEW,
				DATABASE_URL: databaseUrl,
				MAX_PDF_PAGES: '5',
				MAX_UPLOAD_MB: '1',
				EVENT_SIGNING_KEY: 'e2e-signing-key-'.padEnd(32, 'x'),
				// Agents on, so the consent page and the OAuth endpoints are
				// reachable; nothing here makes an outbound request, because the
				// e2e specs seed the client's metadata document as already cached.
				MCP_ENABLED: 'true',
				API_ENABLED: 'true',
				SCIM_ENABLED: 'true',
				// Set here rather than taken from `.env`, where it is commented out:
				// the contributor specs need the dev IdP's contributor accounts to
				// sign in as one.
				OIDC_CONTRIBUTOR_GROUP: 'trust-center-contributors',
				// Offers the jwt-bearer grant; the e2e assertion names another issuer, so
				// it is refused before any key is fetched. A trusted issuer needs a
				// domain list to start: the fixtures' staff are all `@example.test`.
				AGENT_TRUSTED_ISSUERS: 'https://identity.anthropic.com/issuers/e2e',
				AGENT_EMAIL_DOMAINS: 'example.test'
			}
		},
		{
			command: 'node build/index.js',
			url: ORIGIN_PREVIEW,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			// ADDRESS_HEADER for the same reason as above, so that a case moved
			// between the two projects does not quietly change which bucket it
			// spends. ORIGIN is where this server is really reached — the whole
			// point of the project is that BASE_URL disagrees with it.
			// RUN_MIGRATIONS and RUN_JOBS off: this server only renders canonical
			// URLs. The database is migrated before either server starts, and a
			// second job runner on the same database would drain mail and sweep
			// rows under the other server's specs.
			env: {
				ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
				ORIGIN: ORIGIN_PREVIEW,
				PORT: '4174',
				BASE_URL: CONFIGURED_ORIGIN,
				DATABASE_URL: databaseUrl,
				RUN_MIGRATIONS: 'false',
				RUN_JOBS: 'false'
			}
		},
		// The two single-switch servers, in the origin server's shape and for its
		// reasons. The API-only one signs a person in (its spec consents to a
		// grant), so its BASE_URL is the address it is reached at, and
		// compose.dev.yaml registers its callback with the dev IdP.
		{
			command: 'node build/index.js',
			url: API_ONLY,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			env: {
				ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
				ORIGIN: API_ONLY,
				PORT: '4175',
				BASE_URL: API_ONLY,
				DATABASE_URL: databaseUrl,
				RUN_MIGRATIONS: 'false',
				RUN_JOBS: 'false',
				API_ENABLED: 'true'
			}
		},
		{
			command: 'node build/index.js',
			url: MCP_ONLY,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			env: {
				ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
				ORIGIN: MCP_ONLY,
				PORT: '4176',
				BASE_URL: MCP_ONLY,
				DATABASE_URL: databaseUrl,
				RUN_MIGRATIONS: 'false',
				RUN_JOBS: 'false',
				MCP_ENABLED: 'true'
			}
		}
	]
});
