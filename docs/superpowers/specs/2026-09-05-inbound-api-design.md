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
§6.2 now carries the general rule the code implements, and its heading changed with it. §6 also has
a residual on the tier axis that no ordering of actions closes, recorded as the new §6.5. Two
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

**Never cached.** Every response carrying a body this API built carries `Cache-Control: no-store`.
The portal's `/api` subtree is cacheable by design; an authenticated subtree that inherited that
would serve one caller's activity to another through a shared cache.

**Amended 2026-09-06 (D2).** "Every response" was stronger than the code and is narrowed here rather
than left to be discovered. `API_HEADERS` is attached by the handlers, and a rejection raised through
SvelteKit's `error()` — 400, 401, 403, 422, 429 — is built by the framework and carries none of them.
That is an accuracy fix and not a security one: none of those status codes is heuristically cacheable
under RFC 7231 §6.1, so a shared cache stores none of them without an explicit directive telling it
to. Phase 4 hit the identical gap for a 404 elsewhere.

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

### 6.5 A retraction can still widen on the tier axis — known, bounded, and not closed

**Added 2026-09-06 (D2, Task 3).** §6.2 as amended orders the three *actions*, and that closes the
action axis completely. It does not order tier sets, and a retraction can still widen within
`auto_approve`:

```
priority 10   *.acme.example   auto_approve   tiers: []            requires: customer
priority 20   *.acme.example   auto_approve   tiers: ['request']
```

With `customer` asserted, p10 wins and grants nothing. Retract it and p20 wins and grants a blanket
over the `request` tier. Nothing in §6.2 fires: both rules are `auto_approve`, so the filtered rule is
not *stricter* than the winner. This is §6.1's approve-direction fall-through — the behaviour this
document argues for at length — seen from the tier axis instead of the action axis, and it was present
byte-for-byte before and after Task 3's fix. The fix neither introduced it nor missed it.

**It is recorded rather than fixed, deliberately.** Ordering actions is a total order and a mechanical
change. "Did the winner grant something the filtered rule would not have" is a partial order over
tier sets, and choosing to degrade on it changes behaviour §6.1 endorses, in configurations an
operator may have written on purpose. That is a design decision, and inventing one inside a fix round
puts it where nobody can see it.

**What bounds it.** P3 §10.1's `blanketNeedsAHuman` (`src/lib/server/access/verify.ts`) sits
downstream of `decideFromRules` and sends *any* agreement-gated blanket to a human regardless of which
rule minted it — so the widened grant above reaches a person whenever the tier it widens into carries
an agreement. What is left uncovered is a blanket over a tier with no agreement attached, which is a
tier an operator has already decided a stranger may take without one. The instance is also visible:
`labelFiltered` (§6.4) names the rule that was filtered out, in the same event.

The residual stands until a later delivery settles the tier axis. An operator who writes a
label-gated *narrow* `auto_approve` above a broad unconditional one should know that retraction gives
that domain more tiers, not fewer.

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
- **Freezing `meta` per action name** (§12.4). §10's snapshot test is the interim guard.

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
