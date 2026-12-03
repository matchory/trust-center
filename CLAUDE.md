# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Setup: `cp .env.example .env`, then `pnpm dev:up` (Postgres, Mailpit, dev OIDC provider), `pnpm install`, `pnpm db:migrate`, `pnpm dev`.

| Command                                | Notes                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `pnpm lint` / `pnpm format`            | prettier + eslint                                                                 |
| `pnpm check`                           | compiles Paraglide messages, then `svelte-check`                                  |
| `pnpm test:unit`                       | Node environment, no database, `tests/unit/**`                                    |
| `pnpm test:integration`                | Testcontainers Postgres, `tests/integration/**`                                   |
| `pnpm test:e2e`                        | Playwright against the built adapter-node server (`build/index.js`)               |
| `pnpm db:generate` / `pnpm db:migrate` | drizzle-kit; there is no `push` script, and none should be added (see Migrations) |

Running one test:

```sh
pnpm test:unit tests/unit/access-rules.test.ts        # extra args pass through to vitest
pnpm test:integration tests/integration/audit.test.ts -t 'append-only'
pnpm test:e2e tests/e2e/portal.spec.ts --project=app  # --project=origin runs origin.spec.ts only
pnpm test:e2e tests/e2e/request.spec.ts --project=app --no-deps     # skip the serial project
pnpm test:e2e tests/e2e/portal-a11y.serial.spec.ts --project=serial
```

The **`serial` Playwright project** runs `*.serial.spec.ts` on one worker, in file-name order, on the freshly provisioned database, and `app` depends on it. A spec belongs there when it applies the fixture theme, changes branding or access settings that public pages read, or asserts on counts, absence or emptiness of portal content; each such spec restores what it changed in `afterAll`, and one that needs an empty portal is named to sort first (`portal-00-…`). A focused `app` run needs `--no-deps`, or it runs the whole serial project first.

Locally `pnpm test:e2e` rebuilds first (`pnpm build && node build/index.js`); under `CI=1` it assumes the build already happened. It also needs `pnpm dev:up` running — it mints its own throwaway database _inside_ the dev Postgres and signs in against the dev IdP.

**The e2e servers run `build/index.js`, the same entry the Dockerfile's CMD names — not `vite preview`.** Parity was always the intent, but the forcing reason is that `vite preview` reads the socket address and ignores `ADDRESS_HEADER` entirely, so a per-worker client address is unreachable under it. Two settings follow from running the real adapter and are easy to mistake for unrelated breakage: `ORIGIN`, without which adapter-node assumes `https` and refuses every form POST as a CSRF mismatch; and `BODY_SIZE_LIMIT`, without which the adapter's 512K default preempts the upload route's own refusal.

CI (`.github/workflows/ci.yml`) runs lint → check → build → unit → integration → e2e → Docker image smoke test. `pnpm check` and `pnpm build` deliberately run with **no `.env`**, proving the build needs neither secrets nor a database.

## Architecture

SvelteKit (Svelte 5 runes, adapter-node) + Postgres via Drizzle + postgres-js. Ships as one container; `docs/self-hosting.md` is the operator-facing reference and `docs/superpowers/backlog.md` is the single list of known open work. Code comments cite sections of the design documents the build was written from (`spec §6.5` and the like); those specs and plans are not in the repository, so the comment is the record: read what it says rather than looking for the section.

### Layout

- `src/lib/server/**` — all server-only logic, grouped by concern: `access` (requests, rules, grants, expiry), `identity` (requester sessions, magic links), `auth` (OIDC, staff sessions, roles), `content` (the translatable content types plus branding), `delivery` (mediated download + PDF watermarking), `audit`, `mail` (queue + SMTP + templates), `jobs`, `storage`, `db`, `config`.
- `src/routes/(portal)/` — the public, cacheable, cookie-free trust portal, plus the gated `/access` subtree.
- `src/routes/(admin)/admin/` — staff area, guarded by `locals.staff` in its layout load.
- `src/lib/{content,access}-types.ts` — shared enums (tiers, statuses, rule actions) used by both schema and UI.
- `src/lib/components/portal/` — the portal's own primitives (`Band`, `Register`, `PortalField`, `ChoiceCard`, `StatusPill`, `StepsPanel`, the shell's header and footer). The console's `ui/` primitives are not used on public pages.
- `src/lib/portal/words.ts` — the plain words a visitor reads for internal names (tiers, control statuses; spec §5.5 of the portal design). A page never renders a database value for these.
- `src/lib/server/content/theme.ts` and `theme-assets.ts` — the operator theme: colour ramps and validation (`themeIssues`), `brandingCss()`, typeface sniffing, and the upload handling the branding action shares.
- `src/lib/server/content/search.ts` — portal search: Postgres full-text over published public content, built on the same public predicates as the pages.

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

Append-only, enforced by Postgres triggers (`drizzle/0003`, `drizzle/0004`), not by convention: DELETE and TRUNCATE are blocked, and UPDATE may only _clear_ `ip`, `ua`, and `actor_id` — the requester-erasure path. This rests on a companion invariant: **requester personal data appears in `audit_event` only in those three columns**, never in `meta` and never in `subject_id`. Keep it that way when adding events.

`recordEvent()` has no update or delete counterpart. `AuditActor` is a discriminated union so a `staff` actor's id is always a `staff_user.id` and never a raw OIDC `sub`. Action names are permanent once written — `translationAction()` and `resolveMetaAction()` in `src/lib/server/admin/actions.ts` own the naming convention. Reads are keyset-paginated on `seq`, never OFFSET.

### Sessions and cookies

Two independent identities on `event.locals`:

- `staff` — OIDC, role derived from IdP groups (`mapRole`), cookie is `__Host-`-prefixed at `Path=/`.
- `requester` — magic-link verified prospect, cookie is `__Secure-` and **scoped to `/{locale}/access`**, so no public route ever sets a cookie (asserted permanently in `tests/e2e/security.spec.ts`). Switching locale therefore goes through `access/switch` under the locale being _left_, which re-issues the cookie at the target path.

Set and delete options must match attribute for attribute or the deletion silently does nothing. `requesterCookieOptions(locale)` and `STAFF_COOKIE_OPTIONS` are the single source for both — do not inline cookie options at a call site.

### Document delivery

`src/lib/server/delivery/serve.ts` is the one mediated path out of storage, used by two routes that must stay distinct paths (not branches):

- `/api/documents/{fileId}` — `public` tier, streamed untouched, no session.
- `/{locale}/access/documents/{fileId}` — `request` tier, buffered and watermarked per recipient, requires a live grant; it lives under `/access` because that is where the requester cookie is scoped.

The caller-declared `tier` is applied as an equality in the query, so a new tier never widens access by omission. Storage keys are opaque and generated; `StorageAdapter` implementations must never expose a publicly reachable URL, and no method accepts a caller-supplied filename.

### Background jobs

`src/lib/server/jobs/index.ts` declares `JOBS` (mail drain, session cleanup, unverified-request sweep, expiry reminders, retention sweep) as `setInterval` timers started from `init`. Every tick runs under a transaction-scoped Postgres advisory lock (`runJob`), so multiple replicas are safe. `RUN_MIGRATIONS=false` and `RUN_JOBS=false` exist for operators who run migrations and workers separately; both default to on because the shipped deployment is a single container.

Mail is always queued to a table and drained by the job — nothing sends inline. A deployment with no `SMTP_URL` queues without draining, and that is a supported configuration (`MailNotConfigured` is swallowed by the job).

Rate limits live in Postgres (`src/lib/server/ratelimit.ts`) as a single upsert statement — no read-then-write, and no per-replica in-memory counter. Identifiers are hashed into the key so the table never becomes an index of who asked for what.

### Admin content editors

`saveMetaAction` / `saveTranslationAction` in `src/lib/server/admin/actions.ts` cover _translatable content types_ (parse → update → `recordEvent`) and nothing more. Decision, revocation, erasure, and settings surfaces are not content editors and correctly bypass the helper. Generalising it further is a decision, not a refactor: the surfaces that bypass it do so because their writes are not a parse-update-record.

## Migrations

`pnpm db:generate` produces SQL under `drizzle/`, but several migrations are hand-written or hand-extended with triggers and functions that Drizzle cannot express (`0003`, `0004`). Always read the generated SQL before committing, and keep the snapshot in `drizzle/meta/` consistent. Migrations run automatically at boot; the integration and e2e suites both migrate a fresh database from the same folder, so a migration that only works against an existing database will fail there.

## Conventions

- Tabs, single quotes, no trailing commas, 100-column print width (`.prettierrc`).
- Comments in this codebase explain _why a decision was made_, often naming the failure mode it prevents or a spec section. Match that: prefer a comment recording the reason over one restating the code.
- CSP is configured in `vite.config.ts` in `auto` mode with no third-party origins — the public portal makes no external requests and sets no cookies. Keep it that way; the e2e security spec enforces it.

## Things that have already cost somebody a day

Each of these was found the expensive way. They are here rather than in a phase document because they are properties of the codebase, not of the delivery that discovered them.

**Drizzle and postgres-js**

- `db.execute` does **not** apply postgres-js's type parsers. `timestamptz` arrives as Postgres text, `int8` and `bigserial` as strings, `jsonb` as a parsed object whose numerics have already been through a double. Read what matters as text in the projection — `auditsink/serialize.ts` and `api/activity.ts` both do, and both say why.
- A raw `BEGIN` through drizzle is refused (`UNSAFE_TRANSACTION`), because the `BEGIN` and the statement can land on different pooled connections. Use `db.transaction`.
- Postgres reports an explicit `ON DELETE RESTRICT` as **23001** and a default `NO ACTION` as **23503**. Catch both; `deleteGroup` and `deleteLabel` are the precedents.
- A comment inside a ` sql` `` template must not contain a backtick — it terminates the literal and the parse error points at the SQL.
- **An index's `.desc()` emits `DESC NULLS LAST`; a bare `ORDER BY x DESC` means `DESC NULLS FIRST`.** Postgres treats those as different orderings even on a `NOT NULL` column, so the index is used for its predicate and the plan sorts anyway — no error, no slower measurement of the thing you measured, just the benefit gone. Write `.desc().nullsFirst()` to match a bare `ORDER BY … DESC`. And on a **partial** index the predicate must match the query's character for character, for the same silent reason (`access_request_created_idx`, `audit_event_published_idx`). `tests/integration/queue-plan.test.ts` is the shape that catches both: EXPLAIN the SQL the query builder actually emitted, captured through a drizzle `logger`, and assert the **absence of a `Sort` node** — asserting the index's name passes on an index that has stopped helping.

**Tests**

- **Enumerate the referencing set before writing a cleanup.** Three tables reference `api_token` (`api_token_read` and `domain_label.asserted_by` with no cascade, `api_token_label` with one), and `access_rule.required_label_id` references `label` under `RESTRICT` — so `access_rule` must go before the labels its rules point at. Patching one foreign key per failure took three rounds and three sessions during D2.
- Prefer deletes **scoped to rows the file created** over table-wide sweeps. `facts.test.ts` and `rule-label-decision.test.ts` show the pattern; the suite shares one database, so an unscoped delete turns one file's leftovers into another file's failure.
- **`vitest` orders files by size descending by default.** A suite that passes because of that ordering passes for no reason at all — `--sequence.shuffle` is what tells you.
- **Shuffling files and tests together is `--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=N`.** Writing `--sequence.shuffle --sequence.shuffle.tests` crashes vitest 4 before it runs anything (`TypeError: Cannot create property 'tests' on boolean 'true'`), which reads as a broken config rather than a bad flag. Both dimensions matter: `MAIL-SPAN-FLAKE` needed a file shuffle to leak a row from `expiry.test.ts` _and_ a test shuffle to run the case that noticed before the case that was accidentally cleaning up.
- **A leftover row is a leftover _action_.** That flake was a surplus `mail send` span, and the surplus span was a surplus send: a `pending` row left behind with `next_attempt_at` in the past gets claimed by the next file's `drainOutbox`. When a count assertion is one too high, look for work the queue picked up, not just for state the exporter kept.
- **An absence assertion cannot fail.** `expect(locator).toHaveCount(0)` is satisfied the instant it is evaluated — before the form response has landed — so a test asserting that a success element is _missing_ passes whatever the server did. Assert that the refusal **arrives** (`expect(getByTestId('...-throttled')).toBeVisible()`), which is why the refusal paths carry their own test ids. This cost two mutation checks that appeared to prove a limiter worked when the limiter had been removed.
- **`reuseExistingServer` is true unless `CI` is set**, so a server left listening on 4173 by an interrupted run is reused and **your change is never built**. A mutation check against a stale server proves nothing and looks like a pass. `lsof -ti :4173 | xargs kill` before trusting an e2e result you are using as evidence.
- The e2e suite has no `storageState`. A staff session is a real OIDC browser flow via `signInAsAdmin(page)`; an `APIRequestContext` has no session.
- **Branding and published portal content are global to the one e2e database, and the `app` project runs spec files in parallel workers.** A spec that applied the fixture theme made `admin-branding`'s "discard returns the form to what is saved" fail in a combined run and pass alone; a spec asserting an _empty_ portal can never pass once another file has seeded one. Such specs are `*.serial.spec.ts` (see Commands), never `app` specs with a cleanup.
- `--repeat-each` is not a valid stressor here: workers collide on the shared `admin` fixture account, and spec files build fixtures with fixed slugs. Repeat whole runs instead.

**Forms and admin surfaces**

- Repeated form fields are `name="x"` repeated, **not** `x[0]`. `form.getAll` reads the former; the indexed form parses to an empty array and fails validation every time.
- `fail()` in an admin action needs `fail<AdminActionFailure>()`. The bare form narrows the union and drops `message`, which is what `duplicateFail` returns.
- **An admin editor is assembled from four pieces, and a new one uses all four.** The route is `[id=uuid]` (`src/params/uuid.ts`), so a malformed id is a 404 and no load or action checks it; a slug is `slugField` (`src/lib/server/slug.ts`); a form that does not validate returns `invalidFail(parsed.error, fallback)`; and a delete that reads nothing first is `removeAction`, which records the event only when a row went. An `update…` or `delete…` function returns whether the record existed, and `saveMetaAction` answers 404 when it did not. The log is append-only, so an unconditional `recordEvent` turns a double submit, or a form from a stale tab, into an event for something that never happened. Every admin failure is an `AdminActionFailure`; a reason the form cannot derive from the field goes in `message` (`'unrenderable'`, `'purged'`), not in a flag of its own.
- An id that arrives in a form field rather than the path (`categories`, `controls/groups`) is still parsed with `z.string().uuid()` before it reaches a query.
- **`DataTable` composes its test ids as `{testIdPrefix}-{row.id}` with no `-row-` segment.** For a `label-row-<key>` contract the prop is `testIdPrefix="label-row"`. Check what a shared component _emits_, not what the call site intends — an attribute assembled from props is the one nobody verifies.
- A `DataTable` row's `id` is a display key, not necessarily a uuid. The labels page maps `id` to the label key for the test-id contract and carries the real uuid as `recordId` for the delete form, which is what the route's `z.string().uuid()` needs. Both halves move together.
- **`use:enhance` silently discards the result of an action on another route.** Kit's fallback applies a success or failure only when `location.origin + location.pathname === action.origin + action.pathname` — _"otherwise `form` will be updated erroneously"_, `@sveltejs/kit/src/runtime/app/forms.js` — so a form posting to `/admin/tokens?/mint` from `/admin/tokens/new` fetches, resets, invalidates, and drops the response on the floor. No error, no warning; the token mint lost the one credential it existed to produce. A cross-route form must be a **plain native POST**, and then the response renders the action's own page. Two consequences follow and both are load-bearing: the browser lands on `…?/mint`, so a link to the clean path is a **real navigation** and is what dismisses a one-shot reveal (enhanced, the URL is already clean and that link does nothing); and a `fail()` renders the _action's_ page, not the form's, which is why a rejected mint `redirect`s back to the form with the field named in the query instead. Spec §9.7 carries the whole reasoning.

**Access rules and facts**

- **A bare domain does not match its own wildcard**, in rules and in facts alike. `acme.example` and `*.acme.example` are different patterns and neither implies the other. The facts page warns when a fact can satisfy no rule, which is the surface built for exactly this mistake.
- `RULE_PATTERN` must not be widened to admit a catch-all: it is what stops a leaked `facts:write` token from reaching a domain no operator wrote a rule for. Pinned by `tests/unit/access-rules.test.ts`.
- A label key is `^[a-z0-9][a-z0-9_-]*$` — no dots. It travels in a JSON body and lands in `audit_event.meta`.

**TypeScript and tooling**

- `noUncheckedIndexedAccess` is on, so `regex.exec(...)[1]` is `string | undefined`; the repo asserts with `!` (`parseToken`, `decodeCursor`).
- `adapter-node` is configured **inside `vite.config.ts`'s `sveltekit({...})` call**. There is deliberately no `svelte.config.js` — adding one makes SvelteKit warn and ignore the inline config.
- **Invisible characters in source are written as escapes, the BOM's sibling.** The bundle's entry-name normaliser strips combining marks with `/[\u0300-\u036f]/`; written with the literal marks, the range is invisible, survives review, and a diff cannot show which characters it holds. Any regex or string over control, format or combining characters (`security-txt.ts`'s `CONTROL` too) uses `\u` escapes.
- The syslog format's BOM is written as the escape `\ufeff`, never as the character. A literal U+FEFF is invisible in every editor and diff viewer and has slipped in three times. `eslint`'s `local/no-literal-bom` now fails the lint instead of trusting a byte-scan.

**Styling, tokens and branding**

- **`/branding.css` loads _before_ `app.css`.** SvelteKit's `Head.build()` emits component `svelte:head` output ahead of its own stylesheet links, so an operator override written as a plain `:root` block loses the equal-specificity tie to the token layer. `brandingCss()` emits **`:root:root`** for exactly this reason \u2014 do not "simplify" it.
- **Override the `--ui-light-*` / `--ui-dark-*` ramp, never the active `--ui-accent` alias.** `app.css` re-aliases the active token under two dark-mode selectors, so an override of the alias is silently dropped in dark mode. Overriding the ramp leaves the mode switch in one place and needs no JavaScript.
- `tests/unit/theme-tokens.test.ts` forbids `--tc-` in `app.css`. That is why the portal's operator colours arrive through `branding.css` rather than through a `.portal-shell` variable block, and it is a deliberate boundary: the token layer must be readable without knowing what an operator configured.
- **The action colour is never darkened; its ink is chosen.** The accent is darkened to a luminance ceiling because it is drawn as text and as the focus ring. The action colour is only ever a button's ground, so it keeps its value and its ink is whichever of the theme's ink and white contrasts more, with 4.5:1 required or the settings screen refuses it. Running it through the accent's derivation turns an orange `#e89500` brown.
- **The accent surface is a grey plus half the brand's offset from grey**, not the accent blended toward white. Every blend toward white lands on the brand-to-white line, which at the band's luminance is grey for a dark teal: the tinted bands lost the brand's hue without any test failing, because contrast is by luminance. `tests/unit/theme-tokens.test.ts` pins the literals.
- An operator's three brand hexes (`--tc-primary`, `--tc-surface`, `--tc-ink`) define the **light** theme only. Dark mode derives from the token layer plus the accent ramp, because two free-form hex values carry no information about how they behave on a dark ground.

**Portal and delivery**

- **Every visible sentence must be true on every supported deployment and for every outcome of the access flow.** Three shipped wrong before a review caught them: "We email you as soon as it is decided" (a request an access rule declines is never emailed a decision), "has asked for access before" on the resume confirmation (the form only works for an address that has _confirmed_ one), and "Access lasts {n} days" (staff can set another term on any decision). The same check covers sentences that presume a mail server (`SMTP_URL` unset is a supported configuration) or a response time nobody configured. Dictated copy is not exempt; verify each claim against the code that would make it true.
- **"Download all" is all or nothing, and its events are written in one transaction.** Every file is delivered and stamped before any `document.downloaded` event is written; if one cannot be (lapsed access, unpublished file, missing object, the 200 MB ceiling), the answer is `null` and nothing is recorded. The events then go in one transaction so a failure part-way keeps none and fails the response. Either half alone lets the audit log disagree with what a person received, which is the one thing the log exists to rule out.
- **Search, section presence and the pages share one predicate per content type: `portalDocument()`, `shownControl()`, `publicAnswer()`, `livePost()`.** Search once listed documents by a predicate without the page's tier clause, a latent widening the moment a tier is added; presence kept its own copies, free to drift until a section sat in the navigation with nothing on its page. A new public query composes these helpers rather than restating `published = true`.

**And one about verification itself.** Reading a diff tells you what the code says, not what it does. Twice during D2 a conclusion was offered that had not been earned: an intermittent failure called "not reproduced" on the strength of one green run — it reproduced at roughly one run in three — and a stalled agent's edits inspected, judged correct and endorsed, after which actually running them found a deterministic failure. Run it.
