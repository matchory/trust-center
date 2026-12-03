# Integrations subsystem D — Inbound API — Design

**Date:** 2026-09-05
**Status:** Approved design.
Governs subsystem D where it and `2026-08-31-integrations-decomposition.md` differ.
**Author:** Moritz Friedrich (CISO, Matchory), with Claude
**Scoping note:** `docs/superpowers/specs/2026-08-31-integrations-decomposition.md`, §9 D
**Governing design:** `docs/superpowers/specs/2026-08-28-trust-center-design.md`
**Sibling subsystems:** `2026-09-03-event-egress-design.md` (A), `2026-09-04-audit-sink-design.md` (B),
`2026-09-02-otel-egress-design.md` (C)

Section references of the form "§9.3" are to the governing design unless a document is named.
References of the form "note §9 D" are to the decomposition note, "P3 §10.1" to
`2026-08-30-phase-3-nda-workflow-design.md`, and "B §5.3" to subsystem B's design.

**Amended 2026-09-06, after D2 landed.** Implementing §6 proved this document wrong in one place and
incomplete in another, and both corrections change behaviour a later reader would otherwise
re-derive from a defect. §6.2's rule was too narrow: it reasoned only about `deny`, so a filtered
rule that masks a refusal, and a filtered `review` that is itself the refusal, both escaped it —
§6.2 now carries the general rule the code implements, and its heading changed with it. §6 also had
a residual on the tier axis that no ordering of actions closes, recorded as the new §6.5 — **closed
2026-09-07**, where §6.5 now carries the semantics (a shadowing rule's tier set is a ceiling on the
winner's), the two alternatives that were rejected, and what §6.1 behaviour that changes. Two
smaller corrections ride along: §13's per-domain scoping bullet records a decision instead of asking
for one, and §2's "every response" sentence is narrowed to what the code actually does. Nothing
below is rewritten in place without saying so.

**This document dissolves the prerequisite note §9 D asserts.** The note says D's assert-facts half
needs the company-cohort axis, which P3 §17 defers until invite-driven requests become reachable.
They are not reachable: `'invite'` is in `ACCESS_REQUEST_SOURCES` and in the `access_request` CHECK
constraint, and nothing in `src/` ever writes one. So the stated prerequisite is itself gated on
unbuilt work, and D whole would have waited on two things rather than one.

It does not wait. §5 keys an asserted fact to a **domain pattern** — the axis `matchRule` already
evaluates — rather than to a cohort row. The rules engine gains a fact *input*; it does not gain an
identity axis. The cohort axis remains deferred, and D no longer needs it. §12.1 records what this
costs.

---

## 1. What this subsystem is

Scoped tokens, and two capabilities exercised over HTTP by systems the operator runs:

- **`activity:read`** — read the audit log, subsuming Phase 5's "CSV export and per-company access
  reports". Phase 5 is unbuilt; this is what it becomes.
- **`facts:write`** — assert labels about a company, which the Phase 2 rules engine consumes at
  decision time. This is how CRM-driven auto-approval works with **no egress from the application at
  all**: the CRM pushes what it knows inward, rather than this system reaching out to ask. What this
  does and does not buy is stated plainly in §12.3 — the operator still authors one rule per domain;
  what the CRM supplies is the *condition*, toggled without anyone touching the rules page.

D is the first inbound authenticated surface. A, B and C are all outbound.

### 1.1 What D is not

- **Not a way to grant access.** A token asserts facts. Only an operator-authored `access_rule` turns
  a fact into a decision, and §6 keeps that so. A deployment with no rule referencing a label is a
  deployment where `facts:write` changes nothing.
- **Not a public API.** Tokens are minted by staff for systems the operator runs. There is no
  self-service registration, no OAuth, no per-requester token.
- **Not a write path into content.** Documents, agreements, translations and settings are not
  reachable. The only writable state is `domain_label`.

---

## 2. The security boundary

Note §7 records that egress is a new security boundary. Inbound is a larger one, and three
properties hold it.

**No cookie, ever.** The API authenticates by `Authorization: Bearer`. It sets no cookie and reads
none, so `tests/e2e/security.spec.ts`'s permanent assertion that no public route sets a cookie holds
unchanged, and there is no CSRF surface to reason about.

**Outside the locale layer.** `/api/v1/**` is not locale-prefixed and `hooks.ts`'s `reroute` never
rewrites it, exactly as `/api/documents/{fileId}` already works.

**Never cached.** Every `/api/v1` response carries `Cache-Control: no-store`, whatever its status.
The portal's `/api` subtree is cacheable by design; an authenticated subtree that inherited that
would serve one caller's activity to another through a shared cache.

**Amended 2026-09-06 (D2), restored 2026-09-07.** "Every response" was briefly narrowed to the
responses the handlers build, because `API_HEADERS` was attached at each success return and a
rejection raised through SvelteKit's `error()` — 400, 401, 403, 422, 429 — is built by the
framework, past the point any handler runs. The sentence has been restored by fixing the code:
`hooks.server.ts` stamps `API_HEADERS` onto any `/api/v1` response that does not already carry them,
after `resolve` returns, which is the one place a thrown response is reachable. The per-route returns
stay — the stamp is a floor under them.

That the gap was never a leak still holds: none of those status codes is heuristically cacheable
under RFC 7231 §6.1, so a shared cache stored none of them without an explicit directive telling it
to. It was fixed because a stated property of the API surface that is not true is what an enterprise
reviewer checks, and Phase 4 hit the identical gap for a 404 elsewhere.

The stamp is scoped to `/api/v1` and matched on the path, not `event.route.id` — SvelteKit's 404 for
an unmatched path under the prefix carries `route.id: null`, and that response is exactly the one
no per-route return can reach. It deliberately stops short of the rest of `/api`:
`/api/branding/logo` answers `public, max-age=3600` by design, and `/api/documents/{fileId}` sets its
own `no-store` where it has a body to protect. Widening the predicate to `/api/**` would change the
caching of a public endpoint to fix an authenticated one.

### 2.1 Identity resolution stays out of `hooks.server.ts`

`hooks.server.ts` resolves `staff` and `requester` on every request. A third identity resolved there
would tax every page load in the application for the benefit of a handful of routes, and would put a
token lookup on the critical path of the public portal.

Instead the handlers call `requireToken(event, capability)`, which resolves, verifies, checks the
capability and returns the token row or throws. `event.locals` gains nothing.

---

## 3. Tokens

### 3.1 Format

```
tc_<lookup>_<secret>
```

`lookup` is 8 base32 characters from `randomBytes`; `secret` is 32 bytes from `randomBytes`,
base32-encoded. `lookup` is an identifier and carries no entropy budget — it is unique, not secret,
and the whole token's strength is the 32-byte secret.

The fixed `tc_` prefix exists so secret scanners can recognise a leaked token in a repository or a
log. The `lookup` segment exists so verification is one indexed query rather than a scan over every
row hashing each candidate.

### 3.2 Storage: hashed at rest, shown once

`api_token.token_hash` holds the SHA-256 of the presented token. The token itself is displayed once,
at creation, and is not recoverable afterwards. Verification hashes what arrived and compares against
the stored digest in constant time.

**This deliberately departs from `src/lib/server/egress/secret.ts`.** A's endpoint secrets are
*derived* from a root key, so a database-only compromise — a leaked backup, a read replica, a
SQL-injection read — yields no signing material (A §7.1).

The tempting argument for keeping derivation inbound is that a root-key rotation would *silently*
break every customer's CRM integration. That argument is wrong, and A's own code is the counterexample:
`canaryValue` and `CANARY_SETTING_KEY` (`egress/secret.ts:103`) exist precisely to turn silent
re-keying into a loud failure, and `secretVersion` gives a rotation overlap. Both are available here.

**Derivation is declined for a better reason: inbound, it buys nothing.** The row exists either way —
`revoked_at`, `capabilities`, `name`, `last_used_at` and `api_token_label` all need it — so
derivation's saving over a stored digest is one column, against coupling the lifetime of every
customer integration to a single global key. A database compromise still yields no usable token,
which is the property that actually mattered.

### 3.3 Table

`api_token`:

| Column       | Notes                                                            |
| ------------ | ---------------------------------------------------------------- |
| `id`         | UUID; the value an `api-token` audit actor carries                |
| `name`       | operator-facing, e.g. "HubSpot sync"                             |
| `lookup`     | unique; the public segment of the token                          |
| `token_hash` | SHA-256 of the whole token                                       |
| `capabilities` | subset of `activity:read`, `facts:write`                       |
| `created_by` | `staff_user.id` — who minted it                                  |
| `created_at` |                                                                  |
| `expires_at` | nullable                                                         |
| `revoked_at` | nullable; revocation is a soft delete so audit rows keep a target |
| `last_used_at` | see §3.5                                                       |

`api_token_label` holds the labels a `facts:write` token may assert (§5.3).

**`revoked_at` rather than a delete.** Audit rows carry `api_token.id` as an actor for the life of the
log. A hard delete would strand every one of them, and the audit table forbids DELETE precisely so
that history stays resolvable.

### 3.4 Capabilities

Two, and a token may hold either or both: `activity:read`, `facts:write`. There is no third, and no
per-route granularity below them — the two capabilities *are* the two things D does.

### 3.5 `last_used_at` is coarsened

Written only when the stored value is older than five minutes. An uncoarsened `last_used_at` makes
every API call an update to a single hot row, so a CRM polling on a short interval serialises against
itself and holds a row lock for the length of each request.

The cost is that liveness is answerable only to five-minute granularity. §8.2 depends on this being
understood, because it is also the only record that a read happened.

### 3.6 Rate limiting

Reuses `src/lib/server/ratelimit.ts` unchanged: a single Postgres upsert, no read-then-write, no
per-replica counter, and the identifier hashed into the key so the table never becomes an index of
which token called what.

**Amended 2026-09-06 (post-D2 review).** The paragraph above says nothing about *when* in
`requireToken` the slot is consumed, and the shipped order put it last — after the capability check —
which meant a token calling a route its capabilities do not cover was throttled by nothing at all.
The slot is now consumed immediately after `resolveToken`, so the published 120/minute/token counts
**authenticated** calls and not accepted ones. A caller that presents a valid credential and asks
for something it may not have therefore sees 429 once it exceeds the budget, where it previously saw
403 indefinitely.

The credential is still resolved before the limiter, because the bucket is keyed by token and there
is no identity to charge before `resolveToken` returns. That leaves an unauthenticated caller
unthrottled by this API, which is deliberate and recorded as `RATE-PREAUTH` in the backlog rather
than closed here: an unknown credential costs one indexed lookup on `api_token.lookup` and a plain
SHA-256, `consumeRateLimit` is itself an upsert on one row per key — so a pre-auth limiter would add
a write to bound a read of the same order — and keying it by address would collapse every machine
caller behind a proxy with no `ADDRESS_HEADER` into a single bucket, which on this surface is an
availability hazard rather than a defence.

**Amended 2026-09-07 (`RATE-GUESS`): the budget is a setting, and the number is no longer a guess.**
Everything above talks about "the published 120/minute" as if it had been chosen. It had not. There
was no load test, no consumer and no observed polling rate behind it, and it was a literal in
`guard.ts` — so an operator whose automation polls harder than twice a second needed a fork and a
release. For a self-hosted product whose whole integration story is "run your own automation beside
it", that is a support ticket with a release attached.

`API_RATE_LIMIT_PER_MINUTE` is now the budget: 1 to 60,000, default 120, validated at boot like
every other setting. Two things stay fixed on purpose. The **window** is a minute, because
"120 requests per minute" is the published unit and a settable window would make the unit depend on
the deployment. And **no value disables the limiter** — 0 is refused rather than read as "unlimited",
because an operator who means "unlimited" and gets "429 on every authenticated call" has no way to
tell the difference from the outside.

#### What it costs

`tests/bench/ratelimit.bench.ts`, run through its own config so neither standard suite collects it —
a benchmark whose numbers depend on the host is a flaky test on a CI runner, not a check:

```
npx vitest run --config tests/bench/vitest.bench.config.ts
```

**Method.** The integration suite's Testcontainers Postgres (`tests/setup/pg.ts`), migrated from
`drizzle/`, so the measurement runs against the shipped table and index rather than a hand-built
one. `consumeRateLimit` is called with a limit far above the run so every call performs the whole
upsert. Each phase is 5,000 calls spread over N callers that each await their own call before
issuing the next, which is the shape an HTTP handler has; latency is measured around the awaited
call, throughput is calls divided by wall clock. `postgres-js` is opened with `max` equal to the
concurrency, so N callers really are N connections. The whole database is warmed with 5,000
discarded calls before anything is recorded — see the trap at the end.

**Hardware.** Apple M3 Pro, 12 cores, 36 GiB, macOS 26.6.2; Node v26.4.0; Postgres 18.6
(`postgres:18-alpine`) under OrbStack 29.4.0 with 12 CPUs and 16 GiB. **The host was not idle** —
other work was running in the same tree throughout — which is why three runs of the same
configuration are reported rather than one, and why the spread between them is part of the result.

**Sequential, one connection, one caller** — the floor, and what a single polling consumer sees:

| phase | calls/s (3 runs) | p50 ms | p99 ms |
| --- | --- | --- | --- |
| one key throughout | 847 / 799 / 468 | 0.95 / 1.04 / 1.57 | 4.4 / 4.3 / 9.2 |
| a fresh key per call | 915 / 487 / 358 | 1.00 / 1.55 / 1.34 | 2.2 / 9.1 / 20.0 |

**Concurrent, all on one key** — the case that matters, because the bucket is one row per token and
one busy token is one row:

| callers | calls/s (3 runs) | p50 ms | p99 ms |
| --- | --- | --- | --- |
| 1 | 703 / 407 / 461 | 1.2 / 1.9 / 1.3 | 5.6 / 12.1 / 11.3 |
| 2 | 1113 / 1071 / 1238 | 1.4 / 1.5 / 1.4 | 6.8 / 5.6 / 4.6 |
| 4 | 1255 / 1156 / 1032 | 2.6 / 2.8 / 3.2 | 14.1 / 11.1 / 14.3 |
| 8 | 1355 / 901 / 557 | 4.1 / 5.9 / 6.6 | 27.4 / 48.8 / 131.7 |
| 16 | 1558 / 407 / 1385 | 7.3 / 19.1 / 7.5 | 44.9 / 289.6 / 64.9 |
| 32 | 854 / 358 / 1063 | 21.9 / 37.1 / 20.4 | 217.3 / 855.3 / 145.6 |
| 64 | 707 / 366 / 614 | 51.3 / 98.3 / 65.9 | 678.3 / 1187.5 / 538.5 |

**Concurrent, spread across distinct keys** — the contrast, so the row lock can be told apart from
the statement: 656 / 207 / 691 calls/s at one caller, then 1,584 / 1,928 / 472 at eight,
6,070 / 5,457 / 2,386 at 32 and 6,838 / 5,239 / 2,594 at 64.

**What the numbers say.** One call is about a millisecond of one connection, and one *key* tops out
somewhere between 350 and 1,550 calls a second — throughput stops climbing past roughly eight
callers and latency then grows linearly, which is queueing on one row's lock and nothing else.
Distinct keys keep scaling to several thousand a second on the same pool, so the ceiling is the row,
not the table, the index or the statement.

#### So is 120 right?

**Yes, and it survives on a wider margin than anyone intended — but not for the reason it was
picked.** 120/minute is two calls a second. Against a single-row capacity of 350–1,550 a second
that is 0.1–0.6% of the bucket the call has to pass through, and it is the *worst* of the three runs
that gives the tightest of those figures. The limiter is nowhere near being the constraint at the
default, and it takes a budget three orders of magnitude larger before it becomes one. So the number
was never dangerous; it was simply unexplained.

What that also means is that the limiter's cost is **not** the argument for keeping 120. Nothing
about `consumeRateLimit` justifies any particular budget — it would carry 60,000/minute for a single
token on this hardware. What 120 bounds is the work the admitted call goes on to do, and it is kept
because it is a defensible opening policy for an unmeasured consumer, not because the counter needs
it. The change that closes the item is that it is now a number an operator can raise from the
environment, with the measurement written down so raising it is an informed decision rather than a
hope.

The 60,000 ceiling is chosen from the same measurement: 1,000 calls a second per token sits at the
top of the observed single-row band, so above it the row is the queue rather than the setting, and a
larger value would be a typo rather than a policy. It is deliberately optimistic — a deployment
whose Postgres is busier than this laptop will hit the row before it hits 60,000 — and that is the
right side to err on for a ceiling whose job is catching a fat finger.

**What was not measured, and stays a guess.** The cost of the request the slot admits.
`/api/v1/activity` at `limit=500` is a keyset page over `audit_event` plus a `touchToken` upsert, and
120/minute per token permits up to 60,000 audit rows a minute out of one credential. That is where
the real cost of this surface lives, and it is the number worth measuring next; `RATE-GUESS` covered
the limiter, which is what it named.

**One trap for whoever reruns this.** The first measured phase after the migrations run reads 2–3×
slower than the same phase later in the file — 301 calls/s and p95 9.9ms against 890–1,040 and
1.4–1.7ms on the first attempt, which invited exactly the wrong conclusion about sequential calls
being expensive. It is the container still checkpointing and autovacuuming, not the workload. A
per-phase warmup did not fix it because what needed warming was the database; the file now warms the
whole run once in `beforeAll`, and any reordering of the phases must keep that.

---

## 4. Labels

**Labels are operator-defined rows, not free text.** A `label` table administered in the staff area:
`id`, `key`, `description`, `created_at`.

The API may assert only a label that already exists; an unknown key is a 422 and never an implicit
create. Two reasons, and the second is the load-bearing one:

1. A typo would otherwise mint a label nobody authorised, which then sits in the database looking
   like policy.
2. **Token scoping is meaningless against a set that is not enumerated.** §5.3 restricts a token to
   the labels it may assert. If asserting created labels on demand, every token could reach every
   label by naming a new one.

---

## 5. Facts

### 5.1 `domain_label`

| Column        | Notes                                  |
| ------------- | -------------------------------------- |
| `pattern`     | domain pattern, `RULE_PATTERN` shape   |
| `label_id`    | → `label.id`                           |
| `asserted_by` | → `api_token.id`                       |
| `asserted_at` |                                        |

Unique on `(pattern, label_id)`.

**The pattern reuses `RULE_PATTERN` and `patternMatches` from `src/lib/server/access/rules.ts`
verbatim** — an exact domain, or one leading `*.`, with the bare domain still not matching its own
wildcard. One implementation of "does this domain match this pattern", not two that drift.

### 5.2 Assertion is declarative

```
PUT /api/v1/facts      { "pattern": "*.acme.example", "labels": ["customer"] }
GET /api/v1/facts?pattern=*.acme.example
```

`PUT` carries the **complete** label set for that domain, so a CRM syncs state rather than computing
a diff against a view of us it would have to maintain.

**The pattern travels in the body, not in a path segment.** A pattern contains `*.`, and a path
segment carrying it has to be percent-encoded by every caller, in a place where getting it wrong
yields a 404 that reads like "no such domain" rather than "you encoded the wildcard wrong". The body
has no such rule.

### 5.3 Declarative, but bounded by the token's authority

A `PUT` replaces only within the set of labels the token may assert. Labels outside that set are left
untouched, not deleted.

Without the bound, declarative sync and scoped tokens contradict each other: a token scoped to
`customer` sending the full set for a domain would silently retract `partner`, a label it was
explicitly not trusted with. With it, a `customer`-scoped token can neither add nor remove `partner`,
and the response reports the resulting full set so the caller can see what it did not control.

### 5.4 Facts never recompute a decision

Labels are read at exactly one point: `decideFromRules`, called from `src/lib/server/access/verify.ts`
when a requester proves control of their email address. A label retracted afterwards does not touch a
live grant.

This is not a new rule. P3 §4.3 rejected a ranked `tier_ceiling` because **a ceiling recomputes** —
"documents nobody approved appearing inside live grants" — and a recomputing label is the same
failure in different clothing. Decisions are recorded, not recomputed.

Pending requests are unaffected for a different reason: approving one is a staff decision, not a rule
evaluation.

### 5.5 The claim above is only true because §5.6 makes it true

`decideFromRules` has one call site. **`matchRule` has two**, and the second is live.

`domainIsRuleMatched` (`src/lib/server/nda/acceptance.ts:205`) calls `matchRule` directly and returns
`matched?.action === 'auto_approve'`. It is reached through `validAcceptance` from
`narrowByAgreements` (`src/lib/server/access/grants.ts:309`) — **the gated download path, on every
delivery** — and from `activateGrants` (`src/lib/server/nda/activation.ts:101`), **which starts a
grant's term clock**. Its docstring explains the reuse: "two implementations of 'which rule wins'
drift, and this one gates a widening."

So the rules engine is already re-evaluated after a decision is recorded, twice. Adding
`required_label_id` without deciding what that second path does forks into two failures:

- **If the label filter lives only in `decideFromRules`**, `domainIsRuleMatched` keeps seeing the
  unfiltered set. A rule `auto_approve *.acme.example requires customer` then counts as an
  `auto_approve` match for every domain under `acme.example` regardless of labels, so one colleague's
  domain-scoped NDA acceptance covers the whole domain although nobody there was auto-approved. P3
  §6.3's bound is weakened by the mere existence of a label-gated rule, with no compile error.
- **If the filter is shared**, `facts:write` becomes an activation primitive on a path that never
  touches `decideFromRules`: asserting a label flips `domainIsRuleMatched`, a colleague's acceptance
  becomes domain-valid, `activateGrants` finds its requirements satisfied and **an inert grant
  activates and starts its term clock, caused by a token**. Retracting the label then removes
  documents from a live grant mid-term, and §5.4 is simply false.

### 5.6 `domainIsRuleMatched` stays label-blind, deliberately

It does not read `domain_label`, and it additionally requires the matched rule to carry no label:

```ts
return matched?.action === 'auto_approve' && matched.requiredLabelId === null;
```

The reason is not convenience. `domainIsRuleMatched` asks *"has an operator deliberately said this
domain is a company we deal with?"* — and **a label-gated rule is not that statement.** It says "this
domain, if a third-party system currently vouches for it", which is a conditional an operator wrote
for auto-approval and not evidence for widening an NDA's scope to a whole domain.

The predicate is narrowing-only: every rule set that widened acceptance before this change still
widens it, and only label-gated rules — which could not previously exist — fail to. No live label read
appears on the delivery path, so §5.4's claim holds as written rather than by hope.

A unit test asserts `domainIsRuleMatched` ignores `domain_label` entirely (§10).

---

## 6. The rule change

`access_rule` gains one nullable column, `required_label_id` → `label.id`. A rule then reads:

> `auto_approve` for `*.acme.example`, but only if labelled `customer`.

### 6.1 An unsatisfied rule is not a candidate

A rule whose label requirement is unmet is filtered out **before** `matchRule` runs, so a
lower-priority rule can still win:

```
priority 10   *.acme.example   auto_approve   requires: customer
priority 20   *.acme.example   review
```

An unlabelled domain falls through to `review`. The alternative — the rule matches and its decision
degrades to `review` — reads the same in this example and diverges the moment an operator writes a
narrower rule underneath a broader one, where it would mask a rule somebody deliberately wrote.

`matchRule`'s total order is untouched: priority, then exact-beats-wildcard, then longer pattern. Only
the candidate set narrows, which is why this is a filter and not a change to the tie-break. There is
no interaction with `honouredTiers`: `PHASE_TIERS` now equals `SCOPE_TIERS`
(`src/lib/server/access/scope.ts:17`), so it normalises order and no longer clamps anything.

**Read this with §6.2 and §6.5.** The fall-through above is still what happens — the lower-priority
rule still wins and still names the decision — but two guards constrain the *outcome* of winning: a
filtered rule that is stricter on the action axis sends the decision to a human (§6.2), and a filtered
rule's tier set is a ceiling on the winner's (§6.5). Both exist because the filter is monotone the
wrong way, which §6.1's argument reasoned about only in the approve direction and only on the action
axis.

### 6.2 A filtered-out refusal degrades to `review` rather than falling through

§6.1 is safe in the approve direction and unsafe in the deny direction, because the filter is monotone
the wrong way for a rule that refuses:

```
priority 10   *.acme.example   deny           requires: sanctioned
priority 20   *.acme.example   auto_approve
```

Retract `sanctioned` and the deny rule leaves the candidate set, so `auto_approve` wins. **Retracting
a label would widen access** — and a CRM bug that syncs an empty set, or a leaked token, is enough to
cause it. §6.1's argument only ever reasoned about the approve direction.

So: a filtered-out `deny` rule that *would have won* had its label been satisfied degrades the
decision to `review` instead of leaving the candidate set. Approve rules still fall through, which is
what §6.1 wants; refusals fail closed, which is what a refusal must do. A human sees the case either
way, which is the correct outcome for "the system that knew whether this domain was sanctioned did not
answer."

**Amended 2026-09-06 (D2, Task 3).** The paragraph above states the right principle and the wrong
rule, and the rule is what an implementer copies. Two holes, both found by an adversarial review of
the implementation and both reproduced by running the real module rather than argued:

1. **A filtered rule can mask the refusal.** "Would have won" was written as a comparison against the
   *unfiltered* contest — and another filtered rule can win that contest, so the refusal never
   surfaces. Take `p10 review requires PARTNER` (unasserted), `p20 deny requires SANCTIONED`,
   `p30 auto_approve` unconditional. The unfiltered winner is p10, so a check that asks whether the
   deny wins the unfiltered contest answers no. With `sanctioned` asserted the decision is `deny`;
   retract it and the decision is `auto_approve`. That is exactly the CRM-syncs-an-empty-set widening
   this section exists to prevent, arriving through the door the section left open.
2. **`review` is a refusal too, for this purpose.** Take `p10 review requires A`, `p20 auto_approve`.
   With `A`: `review`. Without `A`: `auto_approve`. Retracting a label removed the human from the
   loop — a widening in every sense that matters, and one this section did not name because it only
   ever compared approve against deny.

The stated rationale — retracting a label must never widen access — was always more general than the
rule written under it. So the rule generalises to match: **the three actions are ordered
`deny < review < auto_approve`, and the decision degrades to `review` when a filtered rule matched the
domain, is strictly stricter than the winner, and would beat the winner head-to-head.** A pairwise
head-to-head is sufficient rather than a re-run of the whole contest, because `matchRule`'s comparator
is lexicographic on (priority, exact-beats-wildcard, longer pattern) and its fold is therefore a
pairwise maximum: re-admitting one filtered rule yields `max(winner, rule)`. Ties resolve toward
degradation.

§6.1's approve-direction fall-through is untouched and still correct: a filtered `auto_approve` is
never stricter than the winner, so nothing about it triggers the guard. Verified against every case
in D2's plan, and by brute force over rule universes of size 2 to 5 — every label set against every
strict subset, roughly 900k comparisons — which found **0** retraction-widenings on the action axis
after the change against **36,680** before it. The residual on the *tier* axis, which that count does
not cover, is §6.5.

### 6.3 P3 §10.1's guard is untouched

Auto-approval still may not grant a whole tier or a whole group whose proposal carries an agreement.
A label-gated `auto_approve` is still auto-approval: the requester is still a stranger who clicked a
magic link, and no human still looked.

**This is structural, not an intention.** `blanketNeedsAHuman` (`src/lib/server/access/verify.ts:263`)
already enforces §10.1 downstream of `decideFromRules`, at `verify.ts:139`, so a label-gated
`auto_approve` inherits the guard with no code change at all. The way to break it is to move the
check, not to forget it.

Recorded explicitly anyway, because "the CRM vouched for them" is exactly the argument that would
erode this guard, and it is not a better argument than the one §10.1 already rejected.

### 6.4 A filtered rule leaves a trace

`verify.ts` already writes `blockedBy: 'requirement'` into an event's `meta`, and its comment says
why: to record "why a domain an operator allow-listed reached the queue anyway." A label-filtered
fall-through raises exactly that question and, without this, gets no answer — `meta.ruleId` names the
rule that *won*, and nothing says a higher-priority rule was filtered out. An operator debugging "why
didn't the customer rule fire?" would see an ordinary `review`.

So the decision event's `meta` gains `labelFiltered: [ruleId, …]`, following the `blockedBy` precedent
verbatim. It is configuration data, not personal data, so the audit invariant holds — and per §7.2 it
is visible to `activity:read`, which is precisely the caller who wants it.

### 6.5 A shadowing rule's tier set is a ceiling — the tier axis, closed

**Added 2026-09-06 (D2, Task 3) as a known residual; closed 2026-09-07.** §6.2 as amended orders the
three *actions*, and that closes the action axis completely. It does not order tier sets, and a
retraction could still widen within `auto_approve`:

```
priority 10   *.acme.example   auto_approve   tiers: []            requires: customer
priority 20   *.acme.example   auto_approve   tiers: ['request']
```

With `customer` asserted, p10 wins and grants nothing. Retract it and p20 wins and grants a blanket
over the `request` tier. Nothing in §6.2 fires: both rules are `auto_approve`, so the filtered rule is
not *stricter* than the winner. This is §6.1's approve-direction fall-through — the behaviour this
document argues for at length — seen from the tier axis instead of the action axis, and it was present
byte-for-byte before and after Task 3's fix. The fix neither introduced it nor missed it.

**The rule, as of 2026-09-07.** A **shadowing rule** is a rule that matched the domain, was filtered
out for an unmet label, and would have beaten the winner head-to-head had its label held — the same
set §6.2's refusal check already asks about, now named once and used twice. Its tier set is a
**ceiling** on the winner's: the decision's tiers are the winner's set intersected with every
shadowing rule's.

In the configuration above, the retraction now decides `auto_approve` by p20 and grants `[]`, because
`['request'] ∩ [] = []`. The invariant is stated positively: **for label sets `L' ⊆ L`, the blanket
`decideFromRules` hands out with no human involved is never larger under `L'` than under `L`** — where
a `deny` and a `review` hand out nothing, which is the same convention §6.2's count uses.

**Why the intersection, and not the two alternatives.**

- *Not a degradation to `review`* (§6.2's answer on the action axis). No refusal was silenced here — a
  *narrowing* was. The proportionate response is to reapply the narrowing, not to escalate a
  domain an operator deliberately allow-listed to a human queue. Degrading would also throw away the
  lower-priority rule's decision entirely, which is the masking §6.1 argues against.
- *Not making a matched-but-filtered rule terminal.* That is strictly worse in both directions: it
  masks a `deny` an operator wrote below the filtered rule (`p10 auto_approve requires: customer`
  above `p20 deny` would answer `review` instead of `deny`), and it makes every label-gated rule a
  gate on the whole domain rather than on its own decision.

**What answers the objection this section previously recorded.** The objection was that tier sets are
only a partial order, so degrading on one is a design decision rather than a mechanical change. Both
halves stand — it *is* a design decision, and this section is where it is now made — but no order is
required. The subset lattice has a **meet**, so the ceiling is total and there is no comparison to
invent: intersection is defined for every pair of tier sets, and `matchRule`'s existing total order
still decides *which* rules contribute one.

**What behaviour §6.1 endorses actually changed.** §6.1's fall-through is untouched in the sense that
matters: the lower-priority rule still enters the contest, still wins it, and is still the `ruleId` the
decision names. What changed is that a filtered rule now constrains the *tiers* of the rule that
displaced it, in exactly the configurations where not constraining them would widen — a narrow
label-gated `auto_approve` above a broader one. The common configuration, where a label *earns* extra
tiers, is a superset and the ceiling never binds.

The cost is stated plainly: a stateless decision cannot tell "retracted" from "never asserted" — §5.2
keeps assertion declarative and no assertion history exists — so the ceiling binds for a domain that
never carried the label either. An operator who genuinely wants the broad rule's full tier set for an
unlabelled domain writes the narrow rule at a priority *below* the broad one, where it never wins the
head-to-head and therefore never shadows.

**What still bounds it downstream, unchanged.** P3 §10.1's `blanketNeedsAHuman`
(`src/lib/server/access/verify.ts`) still sits downstream of `decideFromRules` and still sends *any*
agreement-gated blanket to a human regardless of which rule minted it. It was the bound while this was
a residual and it remains the backstop now that the residual is closed; nothing here replaces it.
`labelFiltered` (§6.4) still names every filtered rule in the same event, which is what makes a clamped
tier set reconstructible from the log — `ruleId` names the rule that decided, `labelFiltered` names the
rules that capped it.

**Verified the way §6.2 was.** `tests/unit/rule-tier-monotonicity.test.ts` demonstrates the
configuration above in both states, and sweeps every two-rule universe over two patterns, two
priorities, three actions, four tier sets and three label requirements against both a bare domain and
a subdomain, plus every three-rule combination over a coarser space — every asserted label set against
every subset of it. Before the ceiling: **448** retraction-widenings over the two-rule universes and
**22,070** over the three-rule ones. After it: **0** of both, with the action axis still at the 0 §6.2
established. `tests/integration/rule-label-decision.test.ts` asserts the same through `verifyRequest`
on the *grant's* tiers, past `honouredTiers`, past the request's own set and past §10.1's guard.

---

## 7. Read activity

### 7.1 The endpoint

```
GET /api/v1/activity?cursor=<opaque>&action=<prefix>&limit=<n>
```

Keyset-paginated, never OFFSET. `limit` defaults to 100 and is capped at **500**, matching
`MAX_LIMIT` in `queryEvents` — one table should not have two caps.

### 7.1.1 The cursor is `(xmin, seq)` under a visibility horizon, not `seq`

**A bare `seq` cursor loses rows permanently.** `seq` is `bigserial`, assigned at INSERT and not at
COMMIT, so a row with `seq=97` can become visible *after* a row with `seq=100` has already been read.
A consumer that advanced its cursor to 100 never sees 97, and nothing tells it so. Rolled-back
transactions leave permanent gaps too, so the consumer cannot distinguish "was rolled back" from "was
skipped".

This is not a discovery. B §1.1 states it: *"the window is ordered by `(xmin, seq)`, which is
commit-ish order and not `seq` order. **A reader of the sink's output must not take `seq` to arrive
monotonically**"* — and `currentHorizon` already exists in `src/lib/server/audit/index.ts` as the
shared primitive, because A and B both needed it.

D uses the same composite keyset bounded by `currentHorizon`: a row is returned only once its
transaction has completed, ordered by `(xmin, seq)`. This is the one place D depends on a sibling
subsystem, and §14 records it. The first draft of this document claimed no dependency on A, B or C,
and that claim is exactly what allowed a `seq` cursor to be written down.

**The cursor is an opaque string,** not a bare number. A caller must not be able to construct one:
it encodes two values today, and making it opaque is what allows the key to change without a `/v2`.

**`until` is dropped** rather than made to work. A caller wanting a bounded range can stop reading;
an upper bound interacts with the visibility horizon in a way that has no obvious right answer (rows
below the bound may still be uncommitted), and no consumer has asked for it.

### 7.2 Redaction is an allowlist

The serializer names the fields it includes: `seq`, `action`, `occurred_at`, `subject_type`,
`subject_id`, `meta`, `request_id`, and the actor's **type** without its id.

`ip`, `ua` and `actor_id` are absent by construction rather than by omission, so a personal column
added to `audit_event` later is withheld by default instead of published until somebody notices. This
is the delivery subsystem's rule — the caller-declared tier is applied as an equality so a new tier
never widens access by omission — applied to a serializer.

Exposing the actor's type without its id keeps "a staff member did this" answerable without naming
the person. `subject_id` and `meta` are safe to expose by the standing invariant: requester personal
data appears in `audit_event` only in those three columns, never in `meta` and never in `subject_id`.
**D is now a second reason that invariant must hold** — breaking it no longer merely widens what
erasure must clear, it publishes.

**Amended 2026-09-07 (META-WITHHOLD). The allowlist now has a per-key exception, and `meta` is no
longer served verbatim.** The paragraph above is correct about *requester* data and was never a claim
about staff data: §10 confines its restriction to requesters, so `staff.login.denied` deliberately
records the refused login's `oidcSub`, `email` and `groups`, and `staff.login_failed` records the
IdP's own `error_description`. That was decided before this API existed. With §7.3's "every action is
exposed" it means any `activity:read` token can enumerate the staff directory, the IdP's group names,
and — since several IdPs put the attempted account identifier in `error_description` — every mistyped
address, from unbounded free text nobody reviewed.

The write stands and the publication stops. `WITHHELD_META_KEYS`, in
`src/lib/server/audit/meta-keys.ts` beside the `META_KEYS` declaration it withholds from, names the
keys each action writes but never publishes:

| action               | withheld from consumers      |
| -------------------- | ---------------------------- |
| `staff.login.denied` | `oidcSub`, `email`, `groups` |
| `staff.login_failed` | `errorDescription`           |

Three properties matter, and each is a mechanism rather than an intention:

- **Withheld in the projection, not in the serializer** — `PUBLISHED_META` in
  `src/lib/server/api/activity.ts` removes the keys with jsonb's `-` operator inside the `SELECT`, so
  the values never leave Postgres. That is this section's own construction, one level in: applied to
  keys rather than to columns. It is done in SQL rather than in JavaScript because this column is read
  as *text* on purpose (§4.1) and parsing it to filter a key out would reintroduce the numeric
  corruption the text projection exists to prevent.
- **Per key, not per action** — a withheld key does not blank the event. A consumer still sees that a
  login was refused, with `reason` and `role`, and still sees the IdP's `error` *code*, which is a
  fixed vocabulary and is what alerting on a login-failure burst needs.
- **The two declarations cannot drift** — check E in `tests/unit/audit-meta-keys.test.ts` fails if a
  withheld action or key is not one `META_KEYS` declares. Combined with checks A and D, there is no
  single-sided rename that stays green: at the call site A fails, in the declaration D fails, in the
  withhold list alone E fails.

**Which surfaces this binds, and which it deliberately does not.** There are four readers of
`audit_event.meta` and they are not equivalent. Withholding is about *publishing to a consumer*, not
about the field being sensitive in itself:

- **`activity:read`** — a scoped token, often a third party's automation. Withheld. This is the
  surface the decision was made for.
- **Event egress** (`src/lib/server/egress/enrich.ts`) — withheld, for the same reason: an endpoint
  may be a third-party chat or automation service. These actions genuinely reach it — `isValidPattern`
  accepts `staff.*` as an operator filter, `fanOut` has no action allow-list, and no enricher claims
  those names, so they take the fallback path that carries `meta` verbatim into `data`. The removal is
  applied at the one seam every `EventModel` passes through, not in that branch, so a path added later
  inherits it.
- **The audit sink** (`src/lib/server/auditsink/**`) — **not** withheld, deliberately. It ships the
  ledger verbatim and digest-attested to the operator's own S3/WORM bucket, syslog or OTLP endpoint.
  It is not a consumer; it is the ledger in a second location, and a sink that omits what the ledger
  holds is not the record it claims to be — while the digest chain would not notice, because it covers
  whatever bytes were shipped. `tests/integration/meta-withhold.test.ts` asserts the sink still
  carries all three keys, so applying the list here "for consistency" fails a test.
- **The admin audit page** — **not** withheld. Staff, behind the `locals.staff` guard. The incident
  responder investigating a refused-login burst is who these fields were kept for; withholding them
  from that page would mean the fields are written for nobody.

### 7.3 The interface contract

Every action is exposed, not a curated subset. A curated allowlist goes stale silently, and a
consumer that cannot see an action has no way to learn it missed one.

The contract is `/v1` plus additive-only evolution: **new action names may appear at any time and
consumers must ignore unknown ones.** Action names were already permanent once written
(`src/lib/server/admin/actions.ts` owns the convention); they are now permanent in a second sense,
because a consumer may depend on one.

---

## 8. Audit

### 8.1 A new actor variant

```ts
| { type: 'api-token'; id: string }
```

`id` is always an `api_token.id`. This follows the `subscriber` precedent in
`src/lib/server/audit/index.ts` verbatim, and for the reason that one gives: attributing a
token-caused decision to `system` would make "who approved this" unanswerable in precisely the case
an auditor cares about.

**Permanent once written.** New action names, all through the convention in
`src/lib/server/admin/actions.ts`:

- `api.fact.asserted`, `api.fact.retracted` — actor `api-token`
- `api.fact.deleted` — actor `staff`, for the staff retraction lever in §9
- `api_token.created`, `api_token.revoked` — actor `staff`

`api.fact.deleted` is reserved **now**, while names are still free. §9's lever is small enough to
defer implementing and the name is not: an action name is permanent once written, and discovering the
need for it after `api.fact.retracted` is established means either a second name for one concept or a
staff action attributed to a token.

No personal data reaches any of them. A domain pattern is company data, and the token's name and
digest never appear in `meta`.

### 8.2 Reads are not audited — they are ledgered

A read writes **no `audit_event` row**. The growth argument for this is stronger than it first looks:
`audit_event_forbid_delete` (`drizzle/0003`) blocks DELETE unconditionally and
`src/lib/server/retention.ts` does not reference the table at all — it sweeps `rate_limit`,
`outbound_email` and `event_delivery` only. So rows written by a consumer polling every minute would
be **permanent, forever**, in a table an operator ships to object-locked storage. There is no relief
to appeal to.

But `last_used_at` is too weak to be the whole answer. It is written by *any* authenticated call, so
for a token holding both capabilities it cannot separate a read from a fact assertion — it says only
"this token did something recently."

**So reads go to `api_token_read`, which is not the audit log:** an ordinary table, keyed
`(token_id, day)`, holding `count`, `first_seq` and `last_seq`, upserted per request in the shape
`ratelimit.ts` already uses. One row per token per day, bounded by construction, and it answers the
question that matters to an auditor and that `last_used_at` cannot answer at *any* granularity:
**which rows did that token see.**

It costs one upsert on a path that already performs one for the rate limiter. It is deletable,
sweepable and outside the append-only guarantees — which is the point: this is operational evidence
about an integration, not a record of a decision about a person.

**What it still does not give:** per-request timing, the caller's IP, or which rows were read within a
day beyond the `seq` span. A deployment needing that must read its reverse proxy's logs. Stated in
`docs/self-hosting.md` in the shape B §5.3's honesty note takes, rather than discovered.

---

## 9. Admin surface

Three additions to the staff area, all behind the existing `locals.staff` layout guard:

- **Tokens** — list, mint (the token shown exactly once), revoke. Shows `name`, capabilities,
  assertable labels, `created_by`, `last_used_at`, `expires_at`.
- **Labels** — list, create, describe, delete. Deleting a label in use by a rule is refused, in the
  shape `ScopeGroupInUse` already uses for a group in use.
- **Facts** — which domains carry which labels, asserted by which token and when. Staff may **delete**
  a fact but not create one: deleting is narrowing, so it does not breach "staff do not assert facts",
  and without it there is no lever for the cases that need one — a compromised CRM asserted something
  wrong, or a decommissioned integration's token was revoked and its facts stand forever with no way
  to issue a retracting `PUT`. The alternative remedy, deleting the operator's own rule, takes out
  every legitimate customer with it. Writes `api.fact.deleted` with a `staff` actor.

  The view also **warns on a fact that can satisfy no rule** — see §12.1's fourth cost. Same
  discipline as `RULE_PATTERN` refusing a rule that could never match: caught at entry rather than
  discovered at decision time.

---

## 10. Testing

**Unit.** Constant-time verification and the lookup/secret split; the label candidate filter in
`decideFromRules`, including §6.1's fall-through and §6.2's deny degradation; the redaction allowlist,
asserted *as* an allowlist by adding a column to a fixture row and proving it does not appear; the
`meta` key snapshot (§12.4); and a test asserting `RULE_PATTERN` rejects any pattern with fewer than
two labels, so §12.2's containment cannot be widened silently.

**`domainIsRuleMatched` gets its own unit test** (§5.6): it must ignore `domain_label` entirely, and
must return `false` for a matched `auto_approve` rule that carries a `required_label_id` even when the
label is asserted. This is the test that keeps §5.4 true.

**Integration.** Token lifecycle including revocation and expiry; assertion idempotency; authority
bounding — a `customer`-scoped token neither adds nor removes `partner`, and the response still
reports the full resulting set; and the cursor's correctness under concurrency: a transaction that
inserts a low `seq` and commits *after* a higher `seq` is already visible must still be delivered
(§7.1.1). That last one is the whole reason the cursor is `(xmin, seq)`, and a `seq`-only cursor must
fail it.

There is deliberately **no** test for pagination across a purge of `audit_event`: DELETE on that table
is blocked unconditionally by `audit_event_forbid_delete` and `retention.ts` does not touch it, so the
scenario cannot occur. An earlier draft specified that test, which is how the impossible gets asserted.

**E2E.** The CRM journey end to end: assert `customer`, submit a request from that domain, verify by
magic link, land auto-approved. And its negative, which is the one that matters — the same request
auto-approves **nothing** when the label is retracted before verification, falling through to `review`
per §6.1.

---

## 11. Decisions

| #   | Decision                                          | Cost if wrong                                                                                              |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| D1  | Facts key to a domain pattern, not a cohort row    | A fact binds to whoever controls the domain; see §12.1                                                      |
| D2  | Labels are operator-defined; unknown key is a 422  | An integration cannot self-serve a new label; an operator must add it first                                 |
| D3  | Unsatisfied `auto_approve` is filtered, not degraded | An operator expecting a label requirement to *block* a broader rule underneath it is surprised            |
| D3b | An unsatisfied `deny` degrades to `review` instead  | Asymmetric with D3, which a later reader may take for an oversight rather than §6.2's deliberate choice     |
| D4  | Tokens hashed at rest, not derived from a root key | One column over A's model; the argument for it is §3.2's, not the rotation argument                         |
| D5  | Declarative `PUT` bounded by token authority       | A caller that expects full replacement leaves labels standing it thought it had cleared                     |
| D6  | Every action exposed; additive-only contract       | A consumer breaks on an action name it did not expect, if it failed to ignore unknowns                      |
| D7  | Reads are ledgered in `api_token_read`, not audited | No per-request timing or caller IP; a day's reads collapse to a count and a `seq` span (§8.2)                |
| D8  | `last_used_at` coarsened to five minutes           | Liveness is imprecise, and for a dual-capability token it cannot separate a read from an assertion          |
| D9  | Cursor is opaque `(xmin, seq)` under a horizon     | A dependency on `currentHorizon`, and a cursor a caller cannot construct or reason about (§7.1.1)           |
| D10 | `domainIsRuleMatched` ignores labels, by predicate | A label-gated rule no longer widens NDA domain scope, which is a behaviour change for rule sets using both  |

---

## 12. Known risks

### 12.1 A domain is a weaker identity than a cohort

D1 buys the removal of a prerequisite chain, and it is paid for here. A label on `*.acme.example`
binds to whoever controls that domain and its subdomains — not to a company as an entity. Three
consequences an operator should know:

- A subdomain takeover at a labelled domain is an access-granting event, bounded by whatever rules
  reference that label.
- A company that changes domains loses its labels silently. The CRM re-asserts under the new domain
  and nothing reports the gap.
- Two companies sharing a domain — a group and its subsidiary, an agency and its client — cannot be
  labelled apart.

The cohort axis, if it ever arrives, is what fixes all three. Until then a label should be read as
"this domain", never as "this company", and §9's facts view shows patterns rather than company names
so the staff surface does not imply otherwise.

**The fourth cost, and the one that fires first: two parties author two patterns and nothing checks
they agree.** `patternMatches('*.acme.example', 'acme.example')` is `false` by design — the bare
domain does not match its own wildcard (`rules.ts:32-43`, tested at
`tests/unit/access-rules.test.ts:31`). So:

1. The operator writes the rule for `acme.example` — the exact form, the obvious thing to type.
2. The CRM asserts `customer` on `*.acme.example` — the wildcard, also the obvious thing.
3. A requester at `acme.example` matches the rule, does not carry the label, and falls through to
   `review`.

Auto-approval never fires and nothing reports why. The failure is silent *non*-approval, which is the
hardest kind to notice, because "it went to review" is also the correct behaviour for a domain nobody
labelled. §6.4's `labelFiltered` makes it diagnosable after the fact; §9's warning is what catches it
before a requester ever hits it.

### 12.2 A `facts:write` token is an access-granting primitive at one remove

Bounded by four things: the labels the token may assert (§5.3), the rules an operator wrote
referencing those labels (§6), P3 §10.1's guard on what auto-approval may hand out (§6.3), and the
deny-direction rule in §6.2 that stops a *retraction* from widening anything.

**The strongest bound is one the rules engine provides by accident, and it should be made
deliberate.** `RULE_PATTERN` (`rules.ts:23`) requires at least two dot-separated labels after an
optional `*.` — there is no `*`, and no way to write a catch-all. So an operator **cannot** write
"auto-approve anyone the CRM labels `customer`"; they must author one rule per domain. A leaked
`facts:write` token therefore cannot reach a domain no operator has already written a rule for.

That is real containment, and today it rests on a regex whose comment says nothing about it. The day
somebody adds a catch-all for a "default policy" feature, containment evaporates silently and no test
notices. §10 adds one, and the constant gains a comment naming D as a second reason it may not be
widened.

**Two leaks this does not cover.** `RULE_PATTERN` has no public-suffix awareness: `*.co.uk`,
`*.vercel.app` and `*.github.io` are all valid rule patterns *and* valid fact patterns. That gap
pre-exists D in the staff form; D makes it reachable by a token. And a fact outlives the token that
asserted it, which is why §9 gives staff a delete.

### 12.3 What `facts:write` actually buys, stated honestly

Because there is no catch-all (§12.2), the operator maintains a per-domain rule list either way. The
CRM integration does **not** remove that churn — it relocates the *condition* into a system that
already knows it.

What it buys is real but narrower than "no maintenance": the operator writes the rule once, and the
CRM toggles it. Deal-stage gating, churn revocation and downgrade all become automatic without anyone
touching the rules page. That is worth building. It is not worth claiming that the customer list
maintains itself.

This also corrects §13's original reason for rejecting per-domain token scoping, which argued from
churn that does not in fact exist — see §13.

### 12.4 `meta` becomes a published shape

§7.3 makes action names a public interface. `meta` is the softer half of the same problem, and it is
sharper than it looks next to §7.2: that section's whole argument is that a personal column added
later is withheld **by construction**. `meta` inverts it — a key added to any `recordEvent` call site
anywhere is published by construction. The invariant protecting it (`drizzle/0004`'s comment) is a
convention with no type, no test and no trigger.

Freezing `meta` per action is a larger change to the audit log than D should make, and is deferred.
One cheap guard is not: §10 adds a snapshot test enumerating every `meta` key any `recordEvent` call
site writes, checked against an approved list, so adding one becomes a deliberate two-line change
rather than an accident. That is the same discipline as §10's column test, applied to the half that is
actually unconstrained.

**Amended 2026-09-06 (D2, Task 12).** The guard shipped and it is weaker than the paragraph above
promises, in a way that must be stated here rather than only in a commit message. It reads the TypeScript
AST, so it sees literal keys, shorthand properties and spreads — but a call site whose `meta` it
cannot statically resolve is handled by naming that call site in an approval list, not by resolving
it. One such entry, `src/lib/server/admin/actions.ts`, covers **nine content editors** whose `meta` is
a spread of a Zod-parsed form: adding a field to any of those schemas publishes it to `activity:read`
and the guard stays green. So "adding a key becomes a deliberate two-line change" is true of every
call site the scanner can resolve and false of those nine. What the guard does buy for them is that
they are now *named and explicitly approved* rather than invisible, which is the difference between a
deferral a reader can see and a hole nobody knows about. `docs/superpowers/backlog.md` records the
nine and what closing it would cost.

**Amended 2026-09-07 (META-FREEZE, META-EDITORS, META-NOTE). The freeze exists.**
`src/lib/server/audit/meta-keys.ts` declares, per action name, exactly which `meta` keys that action
may carry, and `recordEvent` applies it to every write — so the deferral above is closed and the
paragraph before it no longer describes the guard.

What it guarantees, precisely:

- **A key no action declares is never written.** `recordEvent` reduces `meta` to the declared set
  before the insert. There is no call site that can opt out, because `recordEvent` is the only writer
  of the column.
- **An undeclared key is dropped, not refused.** Rejecting the write would turn a mislabelled key into
  a failed operator action — a decision already made, an upload already stored — on a ledger that
  cannot be corrected afterwards. So the row is written without the key, the *names* of the dropped
  keys (never their values) are recorded in that row under `metaKeysDropped`, and
  `MetaKeyNotDeclared` is logged always and thrown everywhere but the shipped production container.
  An auditor can therefore find every event that lost a field, permanently, and a developer cannot
  miss having caused one.
- **An action name the file has never seen passes `meta` through untouched**, and that is where the
  two halves of the guard divide. An unknown name is a shape nobody has frozen yet;
  `tests/unit/audit-meta-keys.test.ts` is what refuses to let one reach `main`, because every action
  name any `recordEvent` call site in `src/` can write must appear in the declaration or the test
  fails. Dropping `meta` for unknown actions would buy nothing that test does not already buy, and
  would break `recordEvent` as a fixture — the integration suite writes synthetic action names to
  exercise the append-only triggers and the egress cursor.
- **The nine content editors are enumerated, not approved.** The static guard resolves each
  `saveMetaAction` call site's Zod schema — following a named import for the three shared ones — and
  its `meta` override where it has one, then requires the declaration to match what that produces
  *exactly, in both directions*. Adding a field to any of those nine schemas now fails the test, and
  a declaration the editor stopped emitting fails it too. That is the hole the 2026-09-06 amendment
  above described, and it is closed.
- **Declaring a new key is one line** — the key's name in that action's array — which is the property
  §10's snapshot test was reaching for and could not deliver for the nine.

One payload changed rather than being frozen as found. `ruleSchema.note` is 500 characters an
operator can type anything into, including a customer name or a deal detail, and it was reaching
`meta` on `access_rule.created`, `.updated` and `.deleted`. `meta` is served verbatim, can never be
redacted, and is outside the erasure path, so the note body is no longer published: the three events
carry `noteLength` instead (`0` for no note), which keeps the audit fact without the free text.
`ruleSchema` is unchanged and the note is still stored, shown and editable on `access_rule` — which
is exactly what the audit column is not. `src/routes/(admin)/admin/rules/audit-meta.ts` is the one
place the three events' payload is built, and records why.

**Amended 2026-09-07 (META-WITHHOLD). A declared key can now be written and never published.**
Enumerating what `meta` publishes — which is what building the freeze required — surfaced two payloads
that the freeze itself could not resolve, because the problem was not that they were undeclared. They
were declared, deliberately, and reviewed: `staff.login.denied`'s `oidcSub`/`email`/`groups`, and
`staff.login_failed`'s `errorDescription`. §10 places staff outside its restriction, so nothing was
violated; what changed is that §7.3 later made every action a public interface, and an integration
token enumerating the operator's staff directory is not what those keys were permitted for.

The note above took the other available route — stop writing the value, keep the fact. That route is
wrong here, and the difference is worth stating because it is the choice a future reader will face.
The operator's note has a live home on `access_rule`, so dropping it from `meta` loses nothing an
auditor needs. The refused login has no other home at all: no `staff_user` row exists, so `actor_id`
is null by necessity, and an access review months later has nothing but `meta` to answer "which IdP
identity was this". Dropping the claims would trade a real exposure for a real blind spot.

So `WITHHELD_META_KEYS` — the withhold list §7.2 documents — is declared in
`src/lib/server/audit/meta-keys.ts` next to `META_KEYS`. Two lists in one file, because they are one
decision: "what may be written" and "what is never published", where a reader cannot find either
without the other and check E fails when they disagree. `META_KEYS` remains the freeze on the *write*;
withholding is a property of the *read*, and neither implies the other:

- A key on the withhold list must be declared. Withholding a key no action writes protects nothing
  and reads as a protection that exists.
- A declared key is published unless it is withheld. The default stays the honest one — §7.3's
  argument that a curated subset goes stale silently applies inside `meta` too.

What this does **not** add is a marker on the wire. A consumer is not told that a key was withheld,
the way `metaKeysDropped` tells an auditor that a key was dropped at the write. The names would be
harmless to publish — a key name is a code identifier — but no consumer has asked, and the list is
documented here. Reconsider it if a consumer ever needs to distinguish "this event had no
`errorDescription`" from "it had one and you cannot see it".

---

## 13. Deferred

- **The company-cohort axis**, still, and with it a fact that binds to a company rather than a
  domain. §12.1 is the argument for revisiting it.
- **Per-domain token scoping — reconsidered in D2 on 2026-09-05, and deferred again.** The original
  argument against it was that the allow-list would need maintaining as customers are added, "exactly
  the churn the CRM integration exists to remove." §12.3 shows that churn does not exist: with no
  catch-all in `RULE_PATTERN`, the operator maintains a per-domain rule list regardless, so a
  per-domain token scope costs nothing extra and would tighten §12.2. That argument still stands and
  is still not an argument that it must ship now. What stands in its place is what D2 built: §12.2's
  containment, which no rule pattern can defeat because `RULE_PATTERN` admits no catch-all, and
  §5.3's label authority, which bounds a token to the labels it was minted with in both directions —
  a token cannot assert a label it does not hold, and does not retract one either. Between them, a
  leaked `facts:write` token can reach only domains an operator already wrote a rule for, and only
  with labels an administrator already granted it. **This bullet is a recorded decision, not an open
  action:** a later delivery that wants per-domain scoping is adding depth to a bound that exists,
  not closing a hole.
- **Attribute facts with predicates** (`arr >= 100000`). A predicate language is a large permanent
  surface, and every operator-facing form has to render it. Labels are the smallest thing that
  delivers CRM-driven auto-approval.
- **Per-request read evidence** — timing and caller IP. §8.2's ledger is per token per day.
- **Public-suffix awareness in `RULE_PATTERN`** (§12.2). Pre-exists D; D makes it reachable by a token
  rather than only by a staff form, which raises its priority without making it D's to fix.
- **Webhooks inbound.** D is polled and pushed to; it does not call out. Egress is A's.
- ~~**Freezing `meta` per action name** (§12.4).~~ **Delivered 2026-09-07**, and no longer deferred:
  `src/lib/server/audit/meta-keys.ts` is the declaration and `recordEvent` enforces it. §12.4 states
  what it guarantees.

---

## 14. Dependencies

- Phase 2's rules engine — `src/lib/server/access/rules.ts` and `verify.ts`. §6 modifies both.
- Phase 3's acceptance path — `src/lib/server/nda/acceptance.ts`. §5.6 adds one predicate to
  `domainIsRuleMatched`, which is the only reason §5.4 is true.
- The audit log's actor union — `src/lib/server/audit/index.ts`. §8.1 extends it.
- **`currentHorizon`, from `src/lib/server/audit/index.ts`** — the visibility bound A and B already
  share. §7.1.1 depends on it, and a draft of this document claimed D had no dependency on A, B or C,
  which is precisely what let a `seq` cursor be written down.
- `src/lib/server/ratelimit.ts`, unchanged; `api_token_read` (§8.2) follows its upsert shape.
- `src/lib/server/admin/actions.ts` — the action naming convention, for five new names.
- No dependency on A's or C's delivery machinery. D and B are both readers of the audit log and
  neither constrains the other.

---

## 15. Staging

Note §9 D asked D's design to settle the read/write split "on its merits rather than one inherited
from A's sequencing." Dissolving the prerequisite (preamble) answered a different question — whether
the assert half is *blocked* — and left this one open. It is settled here: **D ships in two stages,
one spec, two implementation plans.**

**D1 — tokens and `activity:read`.** §2, §3, §7, §8.1's actor variant, §8.2's ledger, and the token
admin surface. Read-only, touches no rule, adds no access path, and delivers what Phase 5 promised.

**D2 — labels, facts, and the rule change.** §4, §5 (including §5.6's acceptance-path predicate), §6,
and the label and facts admin surfaces.

The seam is not arbitrary: of the findings the adversarial review raised against this document, every
one but the cursor landed on the facts half. D1 puts a real token model into production before
`facts:write` leans on it, and D2's risk is then isolated to a plan that changes the decision engine
and nothing else.

The order against subsystem E (SCIM) is unchanged — D first — but E is now a defensible insertion
between D1 and D2 for a deployment that considers "a live staff session survives IdP offboarding" the
more urgent defect.
