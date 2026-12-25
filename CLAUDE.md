# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Setup: `cp .env.example .env`, then `pnpm dev:up` (Postgres, Mailpit, dev OIDC provider), `pnpm install`, `pnpm db:migrate`, `pnpm dev`.

| Command                                | Notes                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint` / `pnpm format`            | prettier + eslint                                                                                                                                     |
| `pnpm check`                           | compiles Paraglide messages, then `svelte-check`                                                                                                      |
| `pnpm test:unit`                       | Node environment, no database, `tests/unit/**`                                                                                                        |
| `pnpm test:integration`                | Testcontainers Postgres, `tests/integration/**`                                                                                                       |
| `pnpm test:e2e`                        | Playwright against the built adapter-node server (`build/index.js`)                                                                                   |
| `pnpm db:generate` / `pnpm db:migrate` | drizzle-kit; there is no `push` script, and none should be added (see Migrations)                                                                     |
| `pnpm dev:seed`                        | sample content through `/api/v2` on a running instance; needs `SAMPLE_TOKEN` from `pnpm dev:seed:token` (the `phone-preview` skill has the whole run) |

Running one test:

```sh
pnpm test:unit tests/unit/access-rules.test.ts        # extra args pass through to vitest
pnpm test:integration tests/integration/audit.test.ts -t 'append-only'
pnpm test:e2e tests/e2e/portal.spec.ts --project=app  # --project=origin runs origin.spec.ts only
pnpm test:e2e tests/e2e/request.spec.ts --project=app --no-deps     # skip the serial project
pnpm test:e2e tests/e2e/portal-a11y.serial.spec.ts --project=serial
SHOTS=1 pnpm test:e2e                                  # only the screenshot captures, tagged @shots
```

The **`serial` Playwright project** runs `*.serial.spec.ts` on one worker, in file-name order, on the freshly provisioned database, and `app` depends on it. A spec belongs there when it applies the fixture theme, changes branding or access settings that public pages read, or asserts on counts, absence or emptiness of portal content; each such spec restores what it changed in `afterAll`, and one that needs an empty portal is named to sort first (`portal-00-…`). A focused `app` run needs `--no-deps`, or it runs the whole serial project first. **A full `pnpm test:e2e` is five Playwright runs side by side** (`tests/setup/e2e-run.ts`): the `app`, `origin`, `api-only` and `mcp-only` projects on one database, and the serial specs in five lanes (`tests/setup/e2e-lanes.ts`, the accessibility matrix one per theme), four at a time, each with a database and a server of its own, so no lane waits for another and none sees another's branding. A new serial spec must fall into exactly one lane's pattern; the run refuses to start otherwise. A run with any argument is one Playwright run as before, where `app` depends on `serial`.

Locally `pnpm test:e2e` builds first unless `build/` was made from the same files: the runner hashes what a build reads (`src`, the file it imports from `tools/`, `static`, `messages`, the lockfile and the Vite and TypeScript configs) into `build/.inputs`. Under `CI=1` it assumes the build already happened. It also needs `pnpm dev:up` running — it mints its own throwaway database _inside_ the dev Postgres and signs in against the dev IdP.

**The e2e servers run `build/index.js`, the same entry the Dockerfile's CMD names — not `vite preview`.** Parity was always the intent, but the forcing reason is that `vite preview` reads the socket address and ignores `ADDRESS_HEADER` entirely, so a per-worker client address is unreachable under it. Two settings follow from running the real adapter and are easy to mistake for unrelated breakage: `ORIGIN`, without which adapter-node assumes `https` and refuses every form POST as a CSRF mismatch; and `BODY_SIZE_LIMIT`, without which the adapter's 512K default preempts the upload route's own refusal.

CI (`.github/workflows/ci.yml`) runs four jobs side by side: lint → check → unit; integration; build → e2e; and the Docker image build and its smoke test (`.github/scripts/smoke-image.sh`, which each release leg also runs on the image it publishes). `pnpm check` and `pnpm build` deliberately run with **no `.env`**, proving the build needs neither secrets nor a database. A screenshot capture or other on-demand case is tagged (`@shots`, `@states`) and left out of the default projects, not skipped inside them, so a skip in the report is a case that should have run.

## Architecture

SvelteKit (Svelte 5 runes, adapter-node) + Postgres via Drizzle + postgres-js. Ships as one container; `docs/self-hosting.md` is the operator-facing reference and the repository's GitHub issues are the single list of known open work. Older comments cite sections of design documents (`spec §6.5` and the like) that are not in the repository: do not look for them, and do not add new references.

### Layout

- `src/lib/server/**` — all server-only logic, grouped by concern: `access` (requests, rules, grants, expiry), `identity` (requester sessions, magic links), `auth` (OIDC, staff sessions, roles), `content` (the translatable content types plus branding), `delivery` (mediated download + PDF watermarking), `audit`, `mail` (queue + SMTP + templates), `jobs`, `storage`, `db`, `config`.
- `src/lib/server/ops/**` — the operations layer: one definition per write or read of a content type (`content/`), run by `runOperation`, reached from the console's forms (`adapters/form.ts`), from MCP (`src/lib/server/mcp/`, `src/routes/mcp/`) and from the JSON API (`src/routes/api/v2/`). `src/lib/server/oauth/**` is the authorization server agents sign in through.
- `src/routes/(portal)/` — the public, cacheable, cookie-free trust portal, plus the gated `/access` subtree.
- `src/routes/(admin)/admin/` — staff area, guarded by `locals.staff` in its layout load.
- `src/lib/{content,access}-types.ts` — shared enums (tiers, statuses, rule actions) used by both schema and UI.
- `src/lib/components/portal/` — the portal's own primitives (`Band`, `Register`, `PortalField`, `ChoiceCard`, `StatusPill`, `StepsPanel`, the shell's header and footer). Of the console's `ui/` primitives, public pages use only `Button` and `EmptyState`.
- `src/lib/components/charts/` — every chart in the console, all drawn with LayerChart in the browser: one component per kind (`TimeColumns`, `TimeArea`, `Sparkline`, `CategoryColumns`, `BarList`, `Heatmap`), each inside `ChartFrame`, which holds the chart's height and shows a placeholder until it is drawn. What they share sits beside them: the series tones (`series.ts`), the one curve every line is drawn with (`curve.ts`), time axes and tooltips (`time.ts`), `ChartLegend` (selecting an item isolates its series) and `ChartTable` (buckets) and `ValueTable` (named values), the tables a screen reader gets, since `ChartFrame` is an image to it. `ChartFrame` also gives each chart its keyboard marks (`MarkKeys`, positioned by `style:` directives after mount, so nothing inline is server-rendered), and `ChartView` adds the table view and the CSV link. What a figure counts is said in the `help` of its `Panel` or `StatCard` (`ui/HelpTip`), never in a line of its own on the page. A page composes these and draws no chart of its own; a new kind of chart is a new component here. `Meter` is the one exception, a plain bar for a table cell or a tile.
- `src/lib/portal/words.ts` — the plain words a visitor reads for internal names (tiers, control statuses). A page never renders a database value for these.
- `src/lib/server/content/theme.ts` and `theme-assets.ts` — the operator theme: colour ramps and validation (`themeIssues`), `brandingCss()`, typeface sniffing, and the upload handling the branding action shares.
- `src/lib/server/content/search.ts` — portal search: Postgres full-text over published public content, built on the same public predicates as the pages.
- `src/lib/server/content/answer-library.ts` — library search (`searchLibrary`, behind `answers.search`): which answers fit a questionnaire question, matched by framework mapping, exact question, variant, then full-text, with the answer's state shown and never used to decide.
- `src/lib/answers/` — answer state (`state.ts`, `state-parts.ts`: review, auto-send approval and the rest, shown as its parts) and `normalizeQuestion`, shared by server and console. `src/lib/server/answers/sheet.ts` reads an uploaded xlsx or csv for `answers.import` and refuses a workbook that inflates past its bounds.

### Module boundaries

The lint rule `local/module-boundaries` (`tools/eslint/module-boundaries.js`) holds which layer may import which at run time: `content`, `access`, `audit`, `db` and `delivery` know nothing of `ops`, `mcp`, `rest`, `admin`, `scim` or `jobs`; nothing in `src/lib` imports a route; browser code takes only types from the server. `tests/unit/module-cycles.test.ts` fails on an import cycle, and counts dynamic imports: break one by moving the shared code to a module below both sides.

### Lazy singletons

`getConfig()`, `getDb()`, and `getStorage()` are memoised and instantiated on first call. Importing any of these modules must never open a connection or require a configured environment — `vite build` must work with an empty environment. Config is validated once in `hooks.server.ts`'s `init`, which exits the process on failure rather than 500ing every request.

### Locale routing (two layers)

This is the single most cross-cutting concern; touching it means reading `src/hooks.ts`, `src/hooks.server.ts`, `src/lib/i18n/locale.ts`, and `src/lib/i18n/compiled.ts` together.

- **`COMPILED_LOCALES`** is a build input — the catalogs Paraglide compiled. Prefix routing is _structural_ and uses this list, so `/en/avv` 404s when English is disabled instead of degrading into a lookup for a document slugged `en`.
- **`getConfig().locales`** is the runtime subset an operator enabled via `LOCALES`, always a subset of the compiled set.
- `hooks.ts`'s `reroute` strips the prefix, so **`/de/documents` is not a route id**. Build page hrefs with `localizePath()`, never `resolve()`; eslint's `svelte/no-navigation-without-resolve` is relaxed for links for exactly this reason.
- Every page URL is locale-prefixed. The root layout load 302s unprefixed requests after negotiating `Accept-Language`, and only those responses get `Vary: Accept-Language`.
- `hooks.server.ts` overwrites Paraglide's server AsyncLocalStorage rather than using `paraglideMiddleware`. **`localeStorage.run` must stay the outermost wrapper around `resolve`**, or SSR translations silently fall back to the base locale.
- UI strings live in `messages/{locale}.json` (inlang message-format); `src/lib/paraglide/` is generated and gitignored — never edit it. Content translations live in per-type translation tables and resolve through `pickTranslation()`, which reports `isFallback` so the portal can label fallback content instead of silently mixing languages.

### Audit log

Append-only, enforced by Postgres triggers (the end of `drizzle/0000_baseline.sql`), not by convention: DELETE and TRUNCATE are blocked, and UPDATE may only _clear_ `ip`, `ua`, and `actor_id` — the requester-erasure path. This rests on a companion invariant: **requester personal data appears in `audit_event` only in those three columns**, never in `meta` and never in `subject_id`. Keep it that way when adding events.

`recordEvent()` has no update or delete counterpart. `AuditActor` is a discriminated union so a `staff` actor's id is always a `staff_user.id` and never a raw OIDC `sub`. Action names are permanent once written — `translationAction()` and `resolveMetaAction()` in `src/lib/server/admin/actions.ts` own the naming convention. Reads are keyset-paginated on `seq`, never OFFSET.

### Sessions and cookies

Two independent identities on `event.locals`:

- `staff` — OIDC, role derived from IdP groups (`mapRole`), cookie is `__Host-`-prefixed at `Path=/`.
- `requester` — magic-link verified prospect, cookie is `__Secure-` and **scoped to `/{locale}/access`**, so no public route ever sets a cookie (asserted permanently in `tests/e2e/security.spec.ts`). Switching locale therefore goes through `access/switch` under the locale being _left_, which re-issues the cookie at the target path.

Set and delete options must match attribute for attribute or the deletion silently does nothing. `requesterCookieOptions(locale)` and `STAFF_COOKIE_OPTIONS` are the single source for both — do not inline cookie options at a call site.

### Document delivery

`src/lib/server/delivery/serve.ts` is the one mediated path out of storage. Its single-file reader serves two routes that must stay distinct paths (not branches):

- `/api/documents/{fileId}` — `public` tier, streamed untouched, no session.
- `/{locale}/access/documents/{fileId}` — the gated tiers (`GATED_TIERS`: `request` and `nda`), buffered and watermarked per recipient, requires a live grant; it lives under `/access` because that is where the requester cookie is scoped.

Archives go through `delivery/bundle.ts` and leave through `serve.ts`'s `fileResponse`: "Download all" at `/{locale}/access/documents/all` (gated, all or nothing, see below) and the public pack at `/{locale}/documents/pack`. A requester's own acceptance record is served from `/{locale}/access/records/{acceptanceId}` on the same terms as a gated document; endpoints run without the subtree's layout guard, so its ownership check is the only one.

The caller-declared tiers are applied as a membership test in the query, and named explicitly rather than as "not public", so a new tier never widens access by omission. Storage keys are opaque and generated; `StorageAdapter` implementations must never expose a publicly reachable URL, and no method accepts a caller-supplied filename.

### Background jobs

`src/lib/server/jobs/index.ts` declares `JOBS` (mail drain, egress delivery, audit sink batches, session and token cleanup, agents' pending-action expiry, unverified-request sweep, expiry reminders for grants, reminders of content that expires or is due for review, retention sweep, subscriber notifications) as `setInterval` timers started from `init`. Every tick runs under a transaction-scoped Postgres advisory lock (`runJob`), so multiple replicas are safe. `RUN_MIGRATIONS=false` and `RUN_JOBS=false` exist for operators who run migrations and workers separately; both default to on because the shipped deployment is a single container.

Mail is always queued to a table and drained by the job — nothing sends inline. A deployment with no `SMTP_URL` queues without draining, and that is a supported configuration (`MailNotConfigured` is swallowed by the job).

Rate limits live in Postgres (`src/lib/server/ratelimit.ts`) as a single upsert statement — no read-then-write, and no per-replica in-memory counter. Identifiers are hashed into the key so the table never becomes an index of who asked for what.

### Operations, agents and the JSON API

An **operation** (`defineOperation`, `src/lib/server/ops/define.ts`) is a named, zod-typed write or read with a minimum role, and it is the only code that writes the content types that have one: answers, controls, control groups, certifications, subprocessors, posture statements, document categories, documents, updates and agreements. No operation reads or writes a row about access; the insights (below) return counts over them and nothing else. `runOperation` (`run.ts`) is the one way in. It reads the person's role and `disabled_at` from `staff_user` on every call, runs the handler in one transaction, and maps unique and foreign-key violations to the input field the definition names. An operation's name is permanent, like an audit action: it is the MCP tool's name and the JSON API's OpenAPI `operationId`.

Three transports call it, and none of them holds logic of its own:

- **The console.** `formAction(op, { read, … })` turns a form into an operation call. A route on it has no `recordEvent` and calls no data function that writes; `tests/integration/ops-parity.test.ts` reads the route files to hold that.
- **MCP** at `/mcp`, stateless Streamable HTTP: every request carries its bearer token and is answered by a server built for it.
- **The JSON API** under `/api/v2`, a REST API: `src/lib/server/rest/bindings.ts` names each operation's method and path, `If-Match` carries the version, a refusal is a problem document, and a change that waits answers 202. It has a generated OpenAPI document.

**What an agent may do is the operation's `agent` mode**: `allowed`, `never`, or `confirm`, which stores a **pending action** the person decides on the console's Agents page. The mode is decided inside the operation's transaction from a `current` that locks what it reads. The rule the modes follow: an agent edits a published row's text freely, and anything that changes what a visitor can see, what subscribers are mailed, or what requesters sign waits for the person. That is the published flag, an update's date and a dated update's kind, an agreement version's publish and retire, a document's tier and status, which posture statements the home page shows and their order (`posture.reorder`; published means shown, six at most), which documents are pinned to the home page and their order (`documents.pin`; five places, every pin counts), the removal of one language's texts (`<type>.delete_translation`, built by `deleteTranslationOperation`; emptying a translation is refused and never removes it), and any other field the portal's predicate reads (a control's status across `SHOWN_CONTROL_STATUSES`). A change that waits must be the only change in its call, so the sentence the person confirms is the whole of it. A pending action stores the version of the row its description was read from (`pin`), and a list operation the version of every row it would publish or pin; adding or deleting a document's file moves the document's version. Confirming something the row no longer matches fails as stale. An agent that sends a stale `expectedUpdatedAt` on a change that would wait gets a conflict (`pinUpdatedAt`), never a queued request: queued, it would carry the server's newer version and, confirmed, overwrite an edit it never saw. The sentence comes from the message catalogs (`pending_*`) in the locale `describe` is given, and is stored in every language when the action is. A published agreement version's text is locked for everybody, the console and API clients included, and is corrected by a new version. A new content type needs all of this by hand; `content/controls.ts` is the pattern.

For answers, what waits for a person is: publishing or withdrawing one, changing the tier of a published one, deleting a published one, marking one reviewed, and approving it for sending without review or withdrawing that approval (a call that changes nothing does not wait). Marking a certification, document, control or subprocessor reviewed waits too (`markReviewedOperation`); its owner and review interval are the agent's to change. Creating an answer, importing past questionnaires (always unpublished drafts), variants, references, mappings and outcomes are the agent's to do.

An admin can put content types **under review** on the Agents page (`ops/review.ts`, off by default): an agent's `allowed` change to a published item of such a type then waits as a pending action. An operation's `review` names its type, and it needs `describe` (naming every field the call moves) and `pin`, which `defineOperation` enforces. The setting is read inside the operation's transaction; service principals are unaffected.

**The insights are operations** (`ops/insights.ts`, nine `insights.*` reads): one definition per figure, read by the Insights page (`runConsoleOperation`), its CSV export, MCP and `GET /api/v2/insights/*`, for approvers and for API clients with `insights:read`. Each counts an `InsightScope` (`src/lib/server/analytics/`): a rolling window or calendar days, the timezone its buckets are cut in, and filters by company, document, tier and label. `src/lib/insights.ts` holds the address form of that scope, shared by the page, the export and the drill-down into the request list (`analytics/drill.ts`). A result holds counts, documents and company domains, never a person: `companyDetail` is the console's alone. A GET operation's fields that are not in its path come from the query string (`rest/decode.ts`), typed by the schema.

**Service principals** are the integrations with no person behind them (`src/lib/server/service-principals/`, the console's API clients page). A principal is checked by **scope**, not role: `defineOperation`'s `scope` (`content:read`, `content:write`, `content:publish`) is what the call needs, and `runOperation` reads the principal's scopes fresh on every call. Where an agent's call would be `confirm`, the principal needs the operation's `strongScope` instead and is then simply allowed: **a principal never produces a pending action**, since there is no person to ask, and `content:publish` is confirmed once, on the page that grants it. `scope: null` marks a person's own judgement (`<type>.mark_reviewed`, `answers.set_auto_send`, `pending_actions.get`): no scope reaches it, and a new operation must say which it is. A principal's token is `tct_…` in `service_principal_token`, a table of its own, and is accepted on `/api/v2` only. A client that can only send a fixed header holds a static secret instead (`tcb_…`, credential kind `bearer`), presented as the bearer on every call and carrying every scope the client holds; `/auth/oauth/revoke` revokes the credential when it is presented there, and refuses the secrets that are no bearer token (`tcs_…`, `tcsc_…`) with `unsupported_token_type`. Its audit actor is `service`, with the credential in the `actor_credential_id` column, not in `meta`. `tests/e2e/service-principal.spec.ts` drives the whole path over HTTP.

**The activity feed and facts** (`/api/v2/activity`, `/api/v2/facts`) are no operations: no operation reads or writes an access row, and facts feed access rules. They run behind `clientEndpoint` (`src/lib/server/rest/client-endpoint.ts`) for API clients holding `activity:read` or `facts:write`, refuse a person's agent, and answer even while `API_ENABLED` is off. `authenticateAgent` (`src/lib/server/http/agent-auth.ts`) is the one way into `/api/v2` for both kinds of endpoint, and into `/mcp`: it reads the bearer token, spends the caller's allowance before any body is read, and refuses a disabled person. One rate limit (`API_RATE_LIMIT_PER_MINUTE`) covers the API.

**OAuth** (`src/lib/server/oauth/`) exists only for agents. A client is identified by a Client ID Metadata Document fetched over HTTPS through `fetch-guard.ts`, which pins the connection to an address it vetted as public; there is no dynamic registration. The one other kind is a **registered client** (`registered.ts`, the Agents page's "Clients with a secret"), for agents that take a pasted client id and secret: an admin registers it with one redirect address, its id is `tcagent_…` so it cannot be taken for a document's URL, it reaches `<BASE_URL>/mcp` only, PKCE is optional for it, and the token endpoint checks its secret before it looks at the code or refresh token (`exchangeCode` and `refresh` refuse its tokens without `secretChecked`). `none` stays first in `token_endpoint_auth_methods_supported`: Claude presents its metadata document only then. A grant is one person, one client and one resource (`<BASE_URL>/mcp` or `<BASE_URL>/api/v2`), checked by equality on every call. Codes and tokens are stored as SHA-256 digests. A refresh token is spent by a conditional update in one transaction with the set it issues; one presented again within ten seconds gets a second set, each refresh token records the one it came from, and a grant whose two sets have both been renewed is revoked, as is one whose spent token turns up later.

**SCIM** (`/auth/scim`, `src/lib/server/scim/`) is part of sign-in and not of the API: its own switch (`SCIM_ENABLED`), its own secret (`scim_secret`, created on the console's Sign-in page, two live at most), its own audit actor (`scim`), and no rate limit. No API credential opens it and its secret opens nothing else. Its groups set `staff_user.role` in the transaction that changes them (`scim/groups.ts`), but only once every `OIDC_*_GROUP` has arrived and the admins' has a member (`scimDecides`); before that a change may only take away. At sign-in the lower of the SCIM role and the claim's counts, and a claim with no role is refused whatever SCIM says. A sign-in whose claims were fetched before a change of the person's SCIM role starts over, unless a SCIM role caps it. Locks: the group table, then SCIM users, then staff rows, then grants, each in id order.

Three properties of the surface are easy to undo by accident:

- **`MCP_ENABLED` and `API_ENABLED` are off by default, and off means that switch's agent paths answer 404** (`src/lib/server/http/agent-surface.ts`: `/mcp` is MCP's, `/api/v2` the API's but for activity and facts, OAuth and the Agents page answer while either is on). The hook decides by `event.route.id` as well as by the path: the router decodes a percent-escape before it matches, so a test on the path as written lets `/%6Dcp` through. `tests/e2e/api-only.spec.ts` and `mcp-only.spec.ts` hold the split over HTTP. One exception: a signed-in person's GET or HEAD of the console's Agents page (`/(admin)/admin/agents`, by route id) is let through while both switches are off, so the page can answer with the console's own 404 in its shell; for that route the staff session is read before the refusal. Writes, and anyone without a staff session, still get the bare 404 before the route. `origin.spec.ts` holds all three.
- **The framework's cross-site form check is off** (`csrf.trustedOrigins: ['*']` in `vite.config.ts`, its only switch), because an OAuth client posts a form to `/auth/oauth/token` with no `Origin`. `isCrossSiteFormRequest` in the hook is the check for every other route. Removing either half without the other opens every form action to forgery or closes the token endpoint to every client.
- **A form action and a `+server.ts` run without the console layout's load.** The layout's redirect guards pages that are read; the hook refuses any other method on a `/(admin)/` route with no staff session.

### Admin content editors

`EditorShell` draws an editor's form and owns its save: the page writes no `<form>` and no `use:enhance` for it. A save takes what was posted as saved, field by field, and puts back what was typed since. A component that draws hidden inputs from its own state must hold that state in `kept()` (`src/lib/admin/kept.svelte.ts`), or a reload drops an edit made during a save. `tests/helpers/editor.ts` proves both for a new editor.

## Migrations

`pnpm db:generate` produces SQL under `drizzle/`, but the baseline (`0000_baseline.sql`) ends in hand-written triggers and functions that Drizzle cannot express, and a later migration may need the same. Always read the generated SQL before committing, and keep the snapshot in `drizzle/meta/` consistent. Migrations run automatically at boot; the integration and e2e suites both migrate a fresh database from the same folder, so a migration that only works against an existing database will fail there.

## Conventions

- **Nothing is released, so nothing old is preserved.** No reader for an earlier data shape, no optional field "for older clients", no upgrade note, no check for what an earlier version left behind, no test of a migration's data conversion. Change the schema, the operation and the stored data to the new shape and delete the old path in the same change.
- **A pre-existing problem you come across is yours to fix.** Fix it in the change you are making, or, when fixing it would derail that change, file it as a GitHub issue with what you saw and where, after checking that none covers it. The repository is public: nothing private, no customer or personal data, and no unfixed vulnerability goes in one; tell the person about that instead. Never accept a constraint or a defect as a given or as "house style", and never build a workaround around it: the aim is the best outcome everywhere, not the smallest diff.
- Tabs, single quotes, no trailing commas, 100-column print width (`.prettierrc`).
- **Write almost no comments.** The default is none. One is justified only when the code cannot be understood without it, or when it is written this way instead of a more obvious one and the reason is not visible: a lock order, a security limit, a framework, browser or Postgres trap. Keep it to a line, two at most.
- Never comment what the code, a name, a type or a test already says. No history, no design or product rationale, no spec or review references, no pointers to sibling files, no section labels. If code needs explaining, first try to make it clearer. That reasoning belongs in the commit message or the pull request.
- When you edit code, delete the comments around it that fail this test. Older files still hold many; they are not the style to match.
- CSP is configured in `vite.config.ts` in `auto` mode with no third-party origins — the public portal makes no external requests and sets no cookies. Keep it that way; the e2e security spec enforces it.

## Things that have already cost somebody a day

Each of these was found the expensive way. They are here rather than in a phase document because they are properties of the codebase, not of the delivery that discovered them.

**Drizzle and postgres-js**

- `db.execute` does **not** apply postgres-js's type parsers. `timestamptz` arrives as Postgres text, `int8` and `bigserial` as strings, `jsonb` as a parsed object whose numerics have already been through a double. Read what matters as text in the projection — `auditsink/serialize.ts` and `rest/activity.ts` both do, and both say why.
- A raw `BEGIN` through drizzle is refused (`UNSAFE_TRANSACTION`), because the `BEGIN` and the statement can land on different pooled connections. Use `db.transaction`.
- Postgres reports an explicit `ON DELETE RESTRICT` as **23001** and a default `NO ACTION` as **23503**. Catch both; `deleteGroup` and `deleteLabel` are the precedents.
- A comment inside a ` sql` `` template must not contain a backtick — it terminates the literal and the parse error points at the SQL.
- **An index's `.desc()` emits `DESC NULLS LAST`; a bare `ORDER BY x DESC` means `DESC NULLS FIRST`.** Postgres treats those as different orderings even on a `NOT NULL` column, so the index is used for its predicate and the plan sorts anyway — no error, no slower measurement of the thing you measured, just the benefit gone. Write `.desc().nullsFirst()` to match a bare `ORDER BY … DESC`. And on a **partial** index the predicate must match the query's character for character, for the same silent reason (`access_request_created_idx`, `audit_event_published_idx`). `tests/integration/queue-plan.test.ts` is the shape that catches both: EXPLAIN the SQL the query builder actually emitted, captured through a drizzle `logger`, and assert the **absence of a `Sort` node** — asserting the index's name passes on an index that has stopped helping.

**Tests**

- **Enumerate the referencing set before writing a cleanup.** Nothing that references `service_principal` cascades: `deleteApiClients` (`tests/helpers/api-client.ts`) removes a client with its credentials, tokens, labels and read counts, and the facts, uploads and outcomes that name it go first. And `access_rule.required_label_id` references `label` under `RESTRICT` — so `access_rule` must go before the labels its rules point at. Patching one foreign key per failure took three rounds and three sessions.
- Prefer deletes **scoped to rows the file created** over table-wide sweeps. `facts.test.ts` and `rule-label-decision.test.ts` show the pattern; files that land on the same worker share its database, so an unscoped delete turns one file's leftovers into another file's failure.
- **Integration files run in parallel, each worker on a database of its own** copied from a migrated template (`tests/setup/pg-worker.ts`), on a Postgres that never syncs to disk. The exception is the `horizon` project (`vitest.integration.config.ts`): the audit readers see only rows below the oldest transaction open anywhere on a server, in any of its databases, so the files that call `awaitHorizon`, `holdHorizon` or `currentHorizon` run one after another on a second server. A new file that reads the horizon goes into that list, or it fails only in a full run.
- **`vitest` orders files by size descending by default.** A suite that passes because of that ordering passes for no reason at all — `--sequence.shuffle` is what tells you.
- **Shuffling files and tests together is `--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=N`.** Writing `--sequence.shuffle --sequence.shuffle.tests` crashes vitest before it runs anything (`TypeError: Cannot create property 'tests' on boolean 'true'`), which reads as a broken config rather than a bad flag. Both dimensions matter: one flake needed a file shuffle to leak a row from `expiry.test.ts` _and_ a test shuffle to run the case that noticed before the case that was accidentally cleaning up.
- **A leftover row is a leftover _action_.** That flake was a surplus `mail send` span, and the surplus span was a surplus send: a `pending` row left behind with `next_attempt_at` in the past gets claimed by the next file's `drainOutbox`. When a count assertion is one too high, look for work the queue picked up, not just for state the exporter kept.
- **An absence assertion cannot fail.** `expect(locator).toHaveCount(0)` is satisfied the instant it is evaluated — before the form response has landed — so a test asserting that a success element is _missing_ passes whatever the server did. Assert that the refusal **arrives** (`expect(getByTestId('...-throttled')).toBeVisible()`), which is why the refusal paths carry their own test ids. This cost two mutation checks that appeared to prove a limiter worked when the limiter had been removed.
- **A 30-second timeout in a spec that was fine yesterday may be Postgres out of connections.** A full e2e run is nine servers on the dev Postgres, whose limit is a hundred; at the default pool of ten each, cases stalled in every lane and the only trace was `too many clients already` under one of them. `playwright.config.ts` sets `DATABASE_POOL_MAX` per server; a new server gets one too.
- **Each e2e run listens on free ports of its own** (`tests/setup/e2e-ports.ts`) and never reuses a server, so worktrees can run at once and a run always builds your change. A spec that needs an origin reads `e2eOrigins()` or `baseURL`, never a literal port; the dev IdP accepts a callback on any localhost port.
- The e2e suite has no `storageState`. A worker's first `signInAsAdmin(page)` (or approver, contributor) is a real OIDC browser flow; later ones put that session's cookies into the new context and fall back to the flow when the server no longer honours them. `signInAs(page, account)` is always the flow. An `APIRequestContext` has no session.
- **Branding and published portal content are global to the one e2e database, and the `app` project runs spec files in parallel workers.** A spec that applied the fixture theme made `admin-branding`'s "discard returns the form to what is saved" fail in a combined run and pass alone; a spec asserting an _empty_ portal can never pass once another file has seeded one. Such specs are `*.serial.spec.ts` (see Commands), never `app` specs with a cleanup.
- `--repeat-each` is not a valid stressor here: workers collide on the shared `admin` fixture account, and spec files build fixtures with fixed slugs. Repeat whole runs instead.

**Forms and admin surfaces**

- Repeated form fields are `name="x"` repeated, **not** `x[0]`. `form.getAll` reads the former; the indexed form parses to an empty array and fails validation every time.
- `fail()` in an admin action needs `fail<AdminActionFailure>()`. The bare form narrows the union and drops `message`, which is what `duplicateFail` returns.
- **An admin editor is assembled from three pieces, and a new one uses all three.** The route is `[id=uuid]` (`src/params.ts`), so a malformed id is a 404 and no load or action checks it; a slug is `slugField` (`src/lib/server/slug.ts`); and a form that does not validate returns `invalidFail(parsed.error, fallback)`. An `update…` or `delete…` function returns whether the record existed, and the action answers 404 when it did not. The log is append-only, so an unconditional `recordEvent` turns a double submit, or a form from a stale tab, into an event for something that never happened. Every admin failure is an `AdminActionFailure`; a reason the form cannot derive from the field goes in `message` (`'unrenderable'`, `'purged'`), not in a flag of its own.
- An id that arrives in a form field rather than the path (`categories`, `controls/groups`) is still parsed with `z.string().uuid()` before it reaches a query.
- **`DataTable` composes its test ids as `{testIdPrefix}-{row.id}` with no `-row-` segment.** For a `label-row-<key>` contract the prop is `testIdPrefix="label-row"`. Check what a shared component _emits_, not what the call site intends — an attribute assembled from props is the one nobody verifies.
- A `DataTable` row's `id` is a display key, not necessarily a uuid. The labels page maps `id` to the label key for the test-id contract and carries the real uuid as `recordId` for the delete form, which is what the route's `z.string().uuid()` needs. Both halves move together.
- **A form whose result is a one-shot secret is a plain native POST, never `use:enhance`** (an API client's `?/addSecret`, the SCIM `?/createSecret`). Landing on `…?/addSecret` is load-bearing: the link to the clean path is then a **real navigation**, and is what dismisses the reveal. Enhanced, the page's URL is already the clean one, so that link points at the page already showing and cannot be relied on to dismiss it.

**Access rules and facts**

- **A bare domain does not match its own wildcard**, in rules and in facts alike. `acme.example` and `*.acme.example` are different patterns and neither implies the other. The facts page warns when a fact can satisfy no rule, which is the surface built for exactly this mistake.
- `RULE_PATTERN` must not be widened to admit a catch-all: it is what stops a leaked `facts:write` token from reaching a domain no operator wrote a rule for. Pinned by `tests/unit/access-rules.test.ts`.
- A label key is `^[a-z0-9][a-z0-9_-]*$` — no dots. It travels in a JSON body and lands in `audit_event.meta`.

**Operations and OAuth**

- **Two branches that each add a migration both get the next number.** Git reports the journal and the snapshot as conflicts and says nothing about two `00NN_*.sql` files side by side. Drizzle applies a journal entry only when its `when` is later than the newest applied one, so a database that ran the later-stamped branch first skips the other's migration without a word. Renumbering means regenerating: a renamed file keeps a snapshot whose `prevId` and tables describe the wrong predecessor.
- **A unit test of a rule cannot see whether the hook calls it.** The agent gate and the token endpoint's cross-site refusal both passed every test that imported a handler or drove `handle` with a literal path, and both were wrong in the built server. What the router or the framework does before `handle` is proved over HTTP: `tests/e2e/origin.spec.ts` runs against a server with agents off, `security.spec.ts` against one with them on.
- **A plan test on a table of a few rows names whichever index the planner tossed a coin for.** `oauth-sweep-plan.test.ts` passed alone and failed in a full run. It fills its transaction with a table the size of one in use and analyses it before it reads the plan.

**TypeScript and tooling**

- `noUncheckedIndexedAccess` is on, so `regex.exec(...)[1]` is `string | undefined`; the repo asserts with `!` (`parseToken`, `decodeCursor`).
- The browser flag is `browser` from `$app/env`. `$app/environment` still resolves at build time and has no types, so `pnpm check` fails on it after the e2e suite has passed.
- `adapter-node` is configured **inside `vite.config.ts`'s `sveltekit({...})` call**. SvelteKit reads its configuration only from there: a `svelte.config.js` or `svelte.config.ts` stops the build with an error.
- **Invisible characters in source are written as escapes, the BOM's sibling.** The bundle's entry-name normaliser strips combining marks with `/[\u0300-\u036f]/`; written with the literal marks, the range is invisible, survives review, and a diff cannot show which characters it holds. Any regex or string over control, format or combining characters (`security-txt.ts`'s `CONTROL` too) uses `\u` escapes.
- The syslog format's BOM is written as the escape `\ufeff`, never as the character. A literal U+FEFF is invisible in every editor and diff viewer and has slipped in three times. `eslint`'s `local/no-literal-bom` fails the lint on one.

**Styling, tokens and branding**

- **`/branding.css` loads _before_ `app.css`.** SvelteKit's `Head.build()` emits component `svelte:head` output ahead of its own stylesheet links, so an operator override written as a plain `:root` block loses the equal-specificity tie to the token layer. `brandingCss()` emits **`:root:root`** for exactly this reason — do not "simplify" it.
- **Override the `--ui-light-*` / `--ui-dark-*` ramp, never the active `--ui-accent` alias.** `app.css` re-aliases the active token under two dark-mode selectors, so an override of the alias is silently dropped in dark mode. Overriding the ramp leaves the mode switch in one place and needs no JavaScript.
- `tests/unit/theme-tokens.test.ts` forbids `--tc-` in `app.css`. That is why the portal's operator colours arrive through `branding.css` rather than through a `.portal-shell` variable block, and it is a deliberate boundary: the token layer must be readable without knowing what an operator configured.
- **The action colour is never darkened; its ink is chosen.** The accent is darkened to a luminance ceiling because it is drawn as text and as the focus ring. The action colour is only ever a button's ground, so it keeps its value and its ink is whichever of the theme's ink and white contrasts more, with 4.5:1 required or the settings screen refuses it. Running it through the accent's derivation turns an orange `#e89500` brown.
- **The accent surface is a grey plus half the brand's offset from grey**, not the accent blended toward white. Every blend toward white lands on the brand-to-white line, which at the band's luminance is grey for a dark teal: the tinted bands lost the brand's hue without any test failing, because contrast is by luminance. `tests/unit/theme-tokens.test.ts` pins the literals.
- An operator's three brand hexes (`--tc-primary`, `--tc-surface`, `--tc-ink`) define the **light** theme only. Dark mode derives from the token layer plus the accent ramp, because two free-form hex values carry no information about how they behave on a dark ground.

**Portal and delivery**

- **Every visible sentence must be true on every supported deployment and for every outcome of the access flow.** Three shipped wrong before a review caught them: "We email you as soon as it is decided" (a request an access rule declines is never emailed a decision), "has asked for access before" on the resume confirmation (the form only works for an address that has _confirmed_ one), and "Access lasts {n} days" (staff can set another term on any decision). The same check covers sentences that presume a mail server (`SMTP_URL` unset is a supported configuration) or a response time nobody configured. Dictated copy is not exempt; verify each claim against the code that would make it true.
- **"Download all" is all or nothing, and its events are written in one transaction.** Every file is delivered and stamped before any `document.downloaded` event is written; if one cannot be (lapsed access, unpublished file, missing object, the 200 MB ceiling), the answer is `null` and nothing is recorded. The events then go in one transaction so a failure part-way keeps none and fails the response. Either half alone lets the audit log disagree with what a person received, which is the one thing the log exists to rule out.
- **Restricted answers are shown only through `answerAccess()`** (`access/your-answers.ts`): it reads the opt-in setting, the live grants for a whole tier and the default agreement, and `restrictedAnswer(tiers)` takes only the tiers it returns. Any later reader, a buyer's agent included, goes through it.
- **Search, section presence and the pages share one predicate per content type: `portalDocument()`, `shownControl()`, `publicAnswer()`, `livePost()`.** Search once listed documents by a predicate without the page's tier clause, a latent widening the moment a tier is added; presence kept its own copies, free to drift until a section sat in the navigation with nothing on its page. A new public query composes these helpers rather than restating `published = true`.

**And one about verification itself.** Reading a diff tells you what the code says, not what it does. Twice a conclusion was offered that had not been earned: an intermittent failure called "not reproduced" on the strength of one green run — it reproduced at roughly one run in three — and a stalled agent's edits inspected, judged correct and endorsed, after which actually running them found a deterministic failure. Run it.
