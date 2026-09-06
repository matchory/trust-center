# Inbound API subsystem D1 — tokens and `activity:read` — Carry-over

**Date:** 2026-09-05
**Branch:** `feat/inbound-api-d1`, 13 commits from `ef685a9`
**Spec:** `docs/superpowers/specs/2026-09-05-inbound-api-design.md` (§2, §3, §7, §8.1, §8.2, and
the token half of §9)
**Plan:** `2026-09-05-inbound-api-d1.md` — deleted 2026-09-06 once executed; recoverable from git history
**Ledger:** `.superpowers/sdd/2026-09-05-inbound-api-d1/progress.md`

Records what this subsystem deliberately did not do, what it measured, and the defects it left
standing — in the shape `subsystem-b2-carryover.md` uses. D1 is the read half of the inbound API:
tokens, the guard, the activity window, the read ledger and the admin surface. **D2 — labels,
facts, the rule change and §5.6's acceptance-path predicate — is a separate plan and nothing in it
was built here.**

---

## 1. The thing to read first: what read evidence proves

**`api_token_read` answers "which rows has this token seen" and cannot answer "when".** One row per
token per day, holding a request count and the lowest and highest `seq` served. That is enough to
show an auditor the span a given integration was exposed to, and it survives the token's
revocation, because the row outlives it.

It is not a per-call record and holds no address, by the same choice that keeps `ip` out of the
API's output (spec §7.2). `last_used_at` on the token is coarsened to five minutes (§3.5), so it
answers "is this token still in use" and not "when exactly". A deployment needing per-call detail
reads its reverse proxy's access log — documented for operators in `docs/self-hosting.md` §14 under
*What read evidence lets you claim, and what it does not*.

The second property worth knowing before an auditor asks: **the personal columns are withheld by
construction, and `meta` is not.** `ip`, `ua` and `actor_id` are absent from `api/activity.ts`'s SQL
projection rather than filtered out of a serializer, so a personal column added to `audit_event`
later is withheld by default instead of published until somebody notices. `actorType` therefore says
a staff member approved a request and no column says which one.

**Corrected 2026-09-06, during D2.** This paragraph used to end there, and read "per-person
attribution is not available over this API at all." That was true of the columns and false of the
response, and D2's `meta` audit is what caught it. `meta` is selected as `meta::text` and returned
verbatim, with no allow-list of action names in front of it — so an `activity:read` holder polling
`?action=staff.login.denied` receives `{oidcSub, email, groups}`: a named person and their IdP group
memberships, written deliberately at `src/routes/auth/callback/+server.ts` because a denied login is
exactly the event an operator must be able to attribute. The CLAUDE.md invariant is not breached —
it governs *requester* personal data, and this is staff data — but D1's published claim was.

The operator's decision was to correct the claim rather than narrow the API: the projection is
shipped behaviour, narrowing it mid-plan would need its own tests and would silently drop events a
consumer may already poll for. So the honest statement is the one now in `docs/self-hosting.md` §14:
**an `activity:read` token can name staff members**, and whoever issues one should know that before
they issue it, not after.

---

## 2. The ruling that reversed a Task 3 decision

### 2.1 `audit_event_actor_type_check` was widened in D1, against the plan and against the ledger

Task 3 added `{ type: 'api-token'; id: string }` to `AuditActor` and deliberately **deferred** the
matching database change to D2. The ledger records the reasoning and it was not unsound: nothing in
D1 writes such a row, D2's first `api.fact.asserted` test would hit the constraint violation in its
own RED step, and the failure would be loud, immediate and inside a test rather than latent in
production. The deferral was to be inherited through this document as a named D2 prerequisite.

**That was reversed during Task 8's review, by the operator's decision.** What changed the call was
not the risk of the deferral but the claim standing next to it: the comment on the union member
says the value exists in D1 so that *"the read API publishes `actor.type` as a closed set (spec
§7.2), so the set is complete before the interface goes public rather than gaining a value in D2
that consumers have not seen"*. That was false while the constraint permitted five values — the set
D1 published **was** the old five, and D2 would still have been the release that added one. The
type-level addition on its own bought exactly nothing it claimed to buy.

So `drizzle/0029` was hand-extended with the drop-and-recreate, mirroring what `0025` did for
`subscriber` inside the delivery that introduced it, and the meta snapshot updated to match.

**The paired change the ledger named was made too.** `ACTOR_TYPES` in
`src/routes/(admin)/admin/audit/+page.server.ts` was a fourth copy of the enumeration whose
docstring said "the five values the CHECK constraint permits". Left alone it would have been a
filter unable to name an actor type, silently hiding those rows from the audit page the moment D2
wrote one. `egress/model.ts:16` needed nothing — `actor.type` is a plain string there and
round-trips whatever the row holds.

**What D2 no longer has to do:** neither the constraint nor the admin filter. What it still must do
is write the first `api-token` actor and decide what `subject_type` those events carry.

**The cost of having done it here.** `drizzle/0029` was amended rather than superseded, so a
database that already applied 0029 does not get the ALTER. That is safe for an undeployed branch
and unsafe otherwise; if this branch was ever applied anywhere, the correct repair is a `0030`
carrying the same two statements. Flagged in the commit message as well as here.

### 2.2 The drift that made 2.1 possible is now a test, not a comment

Nothing asserted the TypeScript union against the database constraint, which is why a union member
the schema rejected passed every gate for four commits. `tests/integration/audit.test.ts` now maps
`Record<AuditActor['type'], AuditActor>` and inserts each: a variant added to the union does not
compile until it is listed, and then does not pass until the migration permits it. Verified by
counterfactual — with the ALTER narrowed back to five values it fails with `23514 … violates check
constraint "audit_event_actor_type_check"`, which is precisely the failure D2 would have met.

---

## 3. Deviations from the plan

### 3.1 `getDb` is not exported from `$lib/server/db` — three files, three commits

The plan imports `getDb` from `$lib/server/db` in Tasks 4, 6 and 7. It lives in
`$lib/server/db/instance`; `$lib/server/db` exports only `createDb` and the `Db` type. Caught by
`pnpm check` each time. `env -i pnpm build` was re-run after the first fix specifically because
`db/instance` reaches `getConfig()`, and it still exits 0 — the lazy singleton holds.

### 3.2 The Task 5 concurrency test could not run as written, and initially proved nothing

The plan's test opens a transaction with `db.execute(sql\`BEGIN\`)`. postgres-js refuses that —
`UNSAFE_TRANSACTION: Only use sql.begin, sql.reserved or max: 1` — because the `BEGIN` and the
`INSERT` can land on different pooled connections, which is the exact hazard the test is about.
Rewritten around `db.transaction`, already used in `purge.ts` and `access/scope.ts`.

This matters beyond the fix: **as written, the test failed on the driver in both the counterfactual
and the real implementation**, so the plan's Step 6 ("prove the test discriminates") would have
been satisfied by a test that discriminated nothing. See §5.

### 3.3 `at` was never a `Date`, and the bug was invisible until a row came back

The plan maps `row.at.toISOString()`. `db.execute` returns a `timestamptz` as its Postgres text
form (`2026-09-05 14:51:39.598978+00`), not a `Date`, so that threw `TypeError` the moment the query
returned anything. It stayed hidden because the concurrency test's first assertion expects **zero**
rows — the mapping never ran.

Replaced with the projection `auditsink/serialize.ts` already reads the same column with:
`to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`. That also keeps the microseconds
the driver's own parser truncates to milliseconds (spec §4.1) — the sibling's docstring had
recorded the hazard, and D1's plan reintroduced it.

### 3.4 `meta` was corrupted in the plan's design, and the fix moved the response contract

The plan selects `meta` raw and types it `unknown`. The driver parses jsonb, so an
arbitrary-precision numeric is destroyed before serialization ever happens — the §4.1 failure
`auditsink` avoids by selecting `meta::text`. Measured on this build:

```
{"amount": 1234567890123456789} -> {"amount":1234567890123456800}
{"d": 0.1234567890123456789}    -> {"d":0.12345678901234568}
```

Nothing in this codebase writes such a value to `audit_event.meta` today, so this was recorded as a
known defect at the close of Task 5 and fixed in Task 6, where the response contract lives. `meta`
is now raw jsonb text spliced verbatim by `serializeActivityPage`; `json(page)` cannot be used at
all, because it would either publish the text as a quoted string or re-parse it and corrupt it.
Every other value still goes through `JSON.stringify`, so escaping stays the platform's job.

`JSON.rawJSON` would have been the tidy answer and is not usable: it accepts only primitives, not
objects, and CI and the Docker image both run Node 22.

### 3.5 The admin mint helper cannot be an `APIRequestContext`, and the checkbox encoding was wrong

Two independent errors in the plan's Task 6 e2e block:

- `mintTokenViaAdmin(request, …)` posts to `/admin/tokens/new` with no session. The staff session is
  an OIDC browser flow and `playwright.config.ts` sets no `storageState`, so that request is
  redirected away. The helper takes a `page` and drives the real form — which is what the plan's own
  comment asks for ("a token minted by a fixture would not prove the surface that mints it works").
- The capability fields were encoded `capabilities[0]`, `capabilities[1]`. `form.getAll('capabilities')`
  reads a **repeated** field name, as the tier checkboxes on `/admin/rules` do; the indexed form
  parses to an empty array and fails validation every time.

### 3.6 Added beyond the plan's file list

- `src/lib/admin/sections.ts` — a nav entry, admin-only. Four route files nothing links to is a
  surface an operator cannot find.
- `src/routes/(admin)/admin/tokens/guard.ts` — the plan put the role check inline. It is its own
  module for the reason `/admin/settings/integrations/guard.ts` gives: both route files and every
  action in them need it, and three copies of a role test is how one comes to be forgotten.
- A seventh e2e case, that a revoked token stops being accepted by the API. The two halves of this
  delivery meeting, and the one behaviour neither Task 6's nor Task 7's own tests covered.
- `tests/helpers/db.ts` gained `insertStaffUser`, replacing two hand-rolled copies of a staff
  fixture that used raw SQL and an `as unknown as` cast.

### 3.7 The token store was simplified after Task 3's review

`api_token.capabilities` is typed at the column with `.$type<ApiCapability[]>()`, which deleted two
`as ApiCapability[]` casts and a `.map` spread that was a runtime no-op; `touchToken` moved from a
raw `db.execute` to the query builder, so a column rename can no longer leave it silently
non-matching; `mintToken` stopped returning a `digest` equal to `tokenDigest(token)`; and
`digestsMatch` dropped two hex-validating regexes by comparing the hex **text** as utf8, which
cannot throw, rather than decoding first (`Buffer.from(x, 'hex')` truncates silently). No behaviour
change; `$type` is type-only, so `drizzle/` was untouched.

---

## 4. Measurements

- **Suites at the close of the branch**, all green: **408 unit** across 46 files, **449
  integration** across 46 files, **112 e2e**, `pnpm lint` clean, `pnpm check` **0 errors / 0
  warnings over 2764 files**, and `pnpm check` and `pnpm build` both exit 0 under `env -i` — the CI
  property that the build needs neither secrets nor a database. B2 closed at 397 unit, 429
  integration, 106 e2e.
- **D1's own tests:** 11 unit (4 token format, 4 cursor, 3 bearer/headers), 19 integration (7 token
  store, 4 schema constraints, 6 activity window, 2 read ledger), 6 e2e, plus 1 integration case
  added to `audit.test.ts` for actor coverage. The arithmetic closes: +11 unit, +20 integration, +6
  e2e.
- **`meta` precision**, measured on this build and quoted in §3.4. The corrupting path is the
  driver's jsonb parse, not `JSON.stringify`.
- **Token shape:** `tc_` + 8 base32 chars of lookup + 52 of secret. 40 bits of lookup (unique, so
  collisions surface as an insert failure at mint time, not as an auth ambiguity) and 256 bits of
  secret.
- **CI cost: none.** No new container, no new dependency, no new job. `node:crypto` covers hashing
  and random bytes and the base32 encoder is twelve lines in-tree.

---

## 5. Defects and costs left standing

### 5.1 The Task 5 counterfactual took three attempts to mean anything

The plan's Step 6 is the one place in D1 where a test that passes both ways is invisible, and it
nearly was. Recorded in full because the lesson is the process, not the bug:

1. **Failed on the driver** — `UNSAFE_TRANSACTION` from the raw `BEGIN` (§3.2). A failure, but not
   the test's own.
2. **Failed on `TypeError: row.at.toISOString is not a function`** (§3.3), once the seq-only window
   actually returned a row.
3. **Failed on assertions**, which is what discrimination looks like:

```
concurrency: expected [ { seq: '3', …(7) } ] to have a length of +0 but got 1
paging:      expected [ '6', '7', '8', '9', '10', …(14) ] to deeply equal [ '0', '1', '2', … ]
```

Both restored to green with the `(xmin, seq)` window. The paging case is the more direct
demonstration: a `seq`-only cursor skipped rows 0–5 outright.

### 5.2 The rate limit is 120 requests per minute per token, chosen without measurement

No load test, no consumer, no observed polling rate informed it. It is one upsert on a path that
already performs one, so the limiter is not the cost; the number is a guess at what a reasonable
integration needs and it is documented as fact in `docs/self-hosting.md` §14. A consumer polling
once a second is refused at 120, which may well be wrong in either direction. There is no
environment variable to change it, so changing it is a code change and a release.

### 5.3 `resolveToken` costs one fewer index hit for an unknown lookup than for a real one

The SHA-256 is unconditional and deliberately so — an unknown lookup and a wrong secret pay the
same hashing cost. What remains is the query: a `lookup` that matches nothing returns no row, and
one that matches returns a row whose `token_hash` is then compared. The difference is a single
unique-index probe against a table with, realistically, tens of rows, on a path that also does an
upsert and a conditional update.

Judgement: **not worth anything to an attacker, and not worth fixing.** Extracting signal from it
means distinguishing sub-microsecond differences across a network, against a 429 at 120 requests
per minute, to learn only that a 40-bit lookup segment exists — which yields nothing without the
256-bit secret. Closing it properly means always fetching a row (a decoy) and comparing against a
fixed digest, which adds a code path that must itself be right. Recorded rather than fixed.

### 5.4 `api_token_read` is never swept, and that is deliberate

`retention.ts` was not extended and nothing deletes these rows. Ruling: **deliberate omission, not
a defect.** The table is bounded at one row per token per day, so a token polling every second for a
year leaves 365 rows, and the growth is a function of tokens and time rather than of traffic. The
rows are also the evidence §1 describes — sweeping them on a retention timer would delete the answer
to "which rows has this token seen" for exactly the historical period an auditor asks about.

What makes it safe to leave: the table is ordinary (deletable, `DELETE`-able, no trigger), so an
operator who wants it swept can do so, and a future retention rule needs no migration. The reason it
is not in `audit_event` is the inverse of this — that table forbids DELETE, so a polling consumer
would write permanent rows forever (spec §8.2).

### 5.5 `listTokens` has no direct test

Exercised end to end by the admin surface's e2e cases, which is how Task 3's review left it and
still the position. The function is a select with an `orderBy`; a unit test would restate it.

### 5.6 `createToken`'s insert and its `recordEvent` are not one transaction

A crash between them mints a token no audit event describes. Pre-existing accepted pattern —
`admin/actions.ts` and `delivery/serve.ts` both update-then-record — and the repo reserves `tx` for
writes that must move several rows together (`purge.ts`, `access/verify.ts`). Not introduced here
and not changed here.

### 5.7 The `facts:write` capability is mintable and does nothing

A token holding only `facts:write` authenticates and can call nothing: the only route is
`activity:read`. It is in `API_CAPABILITIES`, has a checkbox on the mint form, and passes the
database CHECK, because the read API publishes the capability set and closing it in D1 is the same
argument §2.1 makes about actor types. Documented as such for operators in §14's capability table.
The e2e suite uses it as the negative case for the 403 path, so it is not untested — it is
unimplemented, on purpose, until D2.

---

## 6. What a later reader does not have to rediscover

- **`db.execute` does not apply postgres-js's type parsers.** `timestamptz` arrives as Postgres
  text, `int8` and `bigserial` as strings, `jsonb` as a parsed object with doubles for numerics.
  Read what matters as text in the projection; `auditsink/serialize.ts` and now `api/activity.ts`
  both do, and both say why.
- **A raw `BEGIN` through drizzle is refused by postgres-js.** Use `db.transaction`.
- **Repeated form fields are `name="x"` repeated,** not `x[0]`. `form.getAll` reads the former.
- **`noUncheckedIndexedAccess` is on,** so `regex.exec(...)[1]` is `string | undefined`; the repo
  asserts with `!` (`parseToken`, `decodeCursor`).
- **The e2e suite has no `storageState`.** A staff session is a real OIDC browser flow via
  `signInAsAdmin(page)`; an `APIRequestContext` has no session and never will until the config
  grows one.
- **A comment inside a `sql\`\`` template must not contain a backtick.** One in an early draft of
  `activity.ts` terminated the template literal and produced a parse error pointing at the SQL.
