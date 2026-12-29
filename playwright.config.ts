import { fileURLToPath } from 'node:url';
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import { CLIENT_ADDRESS_HEADER } from './tests/e2e/fixtures';
import { provisionE2eDatabase } from './tests/setup/e2e-db';
import { isSerialLane, serialLane as laneOf } from './tests/setup/e2e-lanes';
import { provisionE2ePorts } from './tests/setup/e2e-ports';
import { E2E_SLACK_SIGNING_SECRET } from './tests/helpers/slack';

// Free ports, new for each run: two worktrees can run at once, and no run meets a stale server.
// One server per agent switch: a gate reading the wrong switch shows only where the two disagree.
const {
	preview: PREVIEW,
	origin: ORIGIN_PREVIEW,
	apiOnly: API_ONLY,
	mcpOnly: MCP_ONLY
} = await provisionE2ePorts();
const port = (origin: string) => new URL(origin).port;

// Not the address it listens on, so a canonical URL built from the request host fails a test.
const CONFIGURED_ORIGIN = 'https://trust.example.test';

// Screenshot captures and the states sheet run alone, never beside `serial`: a capture applies the
// fixture theme or needs an empty portal. `SHOTS=1 pnpm test:e2e`.
const ON_DEMAND = /@shots|@states/;
const onDemand = process.env.SHOTS || process.env.STATES_URL;

// A lane of a full run (`tests/setup/e2e-run.ts`): its own database and servers, part of the specs.
const lane = process.env.E2E_LANE;
const serialLane = isSerialLane(lane) ? lane : null;

// Awaited here: Playwright reads `webServer.env` before `globalSetup` runs.
const databaseUrl = await provisionE2eDatabase();

// Pools are sized to what each server serves: a full run is nine servers on one Postgres, and at
// the default of ten connections each they exhaust its hundred (`too many clients already`).
// Not `vite preview`, which ignores ADDRESS_HEADER. The first is the one every spec's `baseURL` names.
const allServers: Extract<NonNullable<PlaywrightTestConfig['webServer']>, unknown[]> = [
	{
		command:
			process.env.CI || process.env.E2E_BUILT
				? 'node build/index.js'
				: 'pnpm build && node build/index.js',
		url: PREVIEW,
		reuseExistingServer: false,
		// Covers the build, which takes over a minute while another worktree runs its suite.
		timeout: 300_000,
		// Without ORIGIN adapter-node assumes https and refuses every form POST; without
		// BODY_SIZE_LIMIT its 512K default preempts the upload route's refusal.
		env: {
			DATABASE_POOL_MAX: serialLane ? '4' : '10',
			// No spec may save a Google family: that would download it.
			GOOGLE_FONTS_ENABLED: 'true',
			E2E_FIXTURES: 'true',
			GOOGLE_FONTS_LIST_FIXTURE: fileURLToPath(
				new URL('./tests/fixtures/google-fonts/list.json', import.meta.url)
			),
			ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
			ORIGIN: PREVIEW,
			PORT: port(PREVIEW),
			BODY_SIZE_LIMIT: '40M',
			BASE_URL: PREVIEW,
			DATABASE_URL: databaseUrl,
			MAX_PDF_PAGES: '5',
			MAX_UPLOAD_MB: '1',
			EVENT_SIGNING_KEY: 'e2e-signing-key-'.padEnd(32, 'x'),
			// Pinned: a developer's own .env may have real credentials, and sending on.
			EVENT_EGRESS_ENABLED: 'false',
			SLACK_BOT_TOKEN: 'xoxb-e2e',
			SLACK_SIGNING_SECRET: '',
			TEAMS_APP_ID: '',
			TEAMS_APP_SECRET: '',
			TEAMS_TENANT_ID: '',
			MCP_ENABLED: 'true',
			API_ENABLED: 'true',
			SCIM_ENABLED: 'true',
			OIDC_CONTRIBUTOR_GROUP: 'trust-center-contributors',
			// The e2e assertion names another issuer, so it is refused before any key is fetched.
			AGENT_TRUSTED_ISSUERS: 'https://identity.anthropic.com/issuers/e2e',
			AGENT_EMAIL_DOMAINS: 'example.test',
			// Not UTC on purpose: UTC hides a date read back in the server's local time.
			TZ: 'America/Los_Angeles'
		}
	},
	{
		command: 'node build/index.js',
		url: ORIGIN_PREVIEW,
		reuseExistingServer: false,
		timeout: 60_000,
		// RUN_JOBS off: a second runner would drain mail and sweep rows under the other specs.
		env: {
			GOOGLE_FONTS_ENABLED: 'false',
			ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
			ORIGIN: ORIGIN_PREVIEW,
			PORT: port(ORIGIN_PREVIEW),
			BASE_URL: CONFIGURED_ORIGIN,
			DATABASE_URL: databaseUrl,
			DATABASE_POOL_MAX: '3',
			RUN_MIGRATIONS: 'false',
			RUN_JOBS: 'false'
		}
	},
	// This one signs a person in, so BASE_URL is its real address, registered in compose.dev.yaml.
	{
		command: 'node build/index.js',
		url: API_ONLY,
		reuseExistingServer: false,
		timeout: 60_000,
		env: {
			GOOGLE_FONTS_ENABLED: 'false',
			ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
			ORIGIN: API_ONLY,
			PORT: port(API_ONLY),
			BASE_URL: API_ONLY,
			DATABASE_URL: databaseUrl,
			DATABASE_POOL_MAX: '3',
			RUN_MIGRATIONS: 'false',
			RUN_JOBS: 'false',
			API_ENABLED: 'true',
			// No jobs run here, so nothing is sent.
			EVENT_EGRESS_ENABLED: 'true',
			SLACK_BOT_TOKEN: 'xoxb-e2e',
			SLACK_SIGNING_SECRET: E2E_SLACK_SIGNING_SECRET,
			TEAMS_APP_ID: '00000000-0000-4000-8000-00000000c4a7',
			TEAMS_APP_SECRET: 'e2e',
			TEAMS_TENANT_ID: '00000000-0000-4000-8000-00000000c4a8'
		}
	},
	{
		command: 'node build/index.js',
		url: MCP_ONLY,
		reuseExistingServer: false,
		timeout: 60_000,
		env: {
			GOOGLE_FONTS_ENABLED: 'false',
			ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
			ORIGIN: MCP_ONLY,
			PORT: port(MCP_ONLY),
			BASE_URL: MCP_ONLY,
			DATABASE_URL: databaseUrl,
			DATABASE_POOL_MAX: '3',
			RUN_MIGRATIONS: 'false',
			RUN_JOBS: 'false',
			MCP_ENABLED: 'true'
		}
	}
];

export default defineConfig({
	testDir: 'tests/e2e',
	// Playwright empties this folder when it starts, so lanes running at once each need their own.
	outputDir: lane ? `test-results/${lane}` : 'test-results',
	timeout: 30_000,
	forbidOnly: !!process.env.CI,
	globalTeardown: './tests/setup/e2e-db-teardown.ts',
	use: { baseURL: PREVIEW, locale: 'de-DE', trace: 'retain-on-failure' },

	projects: onDemand
		? [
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
				// These specs change or need global state (branding, an empty portal), so they run alone,
				// before `app`.
				{
					name: 'serial',
					testMatch: serialLane ? laneOf(serialLane).match : /\.serial\.spec\.ts$/,
					grep: serialLane ? laneOf(serialLane).grep : undefined,
					grepInvert: [
						ON_DEMAND,
						...(serialLane ? [laneOf(serialLane).grepInvert ?? []].flat() : [])
					],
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

	webServer: allServers.slice(0, serialLane ? 1 : undefined)
});
