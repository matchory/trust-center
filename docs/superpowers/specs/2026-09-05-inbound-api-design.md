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
  all**: the CRM pushes what it knows inward, rather than this system reaching out to ask.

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

**Never cached.** Every response carries `Cache-Control: no-store`. The portal's `/api` subtree is
cacheable by design; an authenticated subtree that inherited that would serve one caller's activity
to another through a shared cache.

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
SQL-injection read — yields no signing material (A §7.1). That works because signing only ever
produces. Inbound we must verify what a third party presents, and derivation would mean tokens are a
function of the root key: rotating it would silently invalidate every customer's CRM integration at
once, with no signal until their syncs started failing. Independent hashed tokens cost one column and
remove the coupling. A database compromise still yields no usable token, which is the property that
mattered.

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
evaluation. There is no path on which a label change rewrites an outcome.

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
the candidate set narrows, which is why this is a filter and not a change to the tie-break.

### 6.2 P3 §10.1's guard is untouched

Auto-approval still may not grant a whole tier or a whole group whose proposal carries an agreement.
A label-gated `auto_approve` is still auto-approval: the requester is still a stranger who clicked a
magic link, and no human still looked.

Recorded explicitly because "the CRM vouched for them" is exactly the argument that would erode this
guard, and it is not a better argument than the one §10.1 already rejected.

---

## 7. Read activity

### 7.1 The endpoint

```
GET /api/v1/activity?since=<seq>&until=<seq>&action=<prefix>&limit=<n>
```

Keyset-paginated on `seq`, never OFFSET, matching how admin reads already work. The cursor is the
last `seq` returned.

**`since` is exclusive and `until` is inclusive.** `since` is a cursor — a caller feeds back the last
`seq` it saw, and an inclusive reading would re-deliver that row on every poll forever. `until` is a
bound on a range a caller asked for, where excluding the named row would be surprising. `limit`
defaults to 100 and is capped at 1000; a larger value is clamped rather than refused, because a
caller that asks for too much wants rows, not an error.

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
- `api_token.created`, `api_token.revoked` — actor `staff`

No personal data reaches any of them. A domain pattern is company data, and the token's name and
digest never appear in `meta`.

### 8.2 Reads are not audited, and what that costs

Deliberate. An append-only table that forbids DELETE, plus a consumer polling every minute, is
unbounded growth whose only relief is the retention sweep — and the rows would be almost entirely
self-referential, recording reads of the log inside the log.

The authenticated, rate-limited call with a coarsened `last_used_at` (§3.5) is the liveness record
instead.

**The cost:** "who exported the activity log, and when" is answerable only to five-minute granularity,
and only for the most recent read by each token. A deployment that must evidence every export cannot
do so from this system. This belongs in `docs/self-hosting.md` in the shape B §5.3's honesty note
takes — stated plainly, where an operator looks, rather than discovered.

---

## 9. Admin surface

Three additions to the staff area, all behind the existing `locals.staff` layout guard:

- **Tokens** — list, mint (the token shown exactly once), revoke. Shows `name`, capabilities,
  assertable labels, `created_by`, `last_used_at`, `expires_at`.
- **Labels** — list, create, describe, delete. Deleting a label in use by a rule is refused, in the
  shape `ScopeGroupInUse` already uses for a group in use.
- **Facts** — read-only. Which domains carry which labels, asserted by which token and when. Staff do
  not assert facts by hand; an operator who wants a permanent statement about a domain writes a rule.

---

## 10. Testing

**Unit.** Constant-time verification and the lookup/secret split; the label candidate filter in
`decideFromRules`, including the fall-through case in §6.1; the redaction allowlist, asserted as an
allowlist by adding a column to a fixture row and proving it does not appear.

**Integration.** Token lifecycle including revocation and expiry; assertion idempotency; authority
bounding — a `customer`-scoped token neither adds nor removes `partner`, and the response still
reports the full resulting set; keyset pagination across a retention purge, so a deleted `seq` range
does not strand a cursor.

**E2E.** The CRM journey end to end: assert `customer`, submit a request from that domain, verify by
magic link, land auto-approved. And its negative, which is the one that matters — the same request
auto-approves **nothing** when the label is retracted before verification, falling through to
`review` per §6.1.

---

## 11. Decisions

| #   | Decision                                          | Cost if wrong                                                                                              |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| D1  | Facts key to a domain pattern, not a cohort row    | A fact binds to whoever controls the domain; see §12.1                                                      |
| D2  | Labels are operator-defined; unknown key is a 422  | An integration cannot self-serve a new label; an operator must add it first                                 |
| D3  | Unsatisfied rule is filtered, not degraded         | An operator expecting a label requirement to *block* a broader rule underneath it is surprised              |
| D4  | Tokens hashed at rest, not derived from a root key | One more column than A's model, and a leaked hash column still reveals which tokens exist                   |
| D5  | Declarative `PUT` bounded by token authority       | A caller that expects full replacement leaves labels standing it thought it had cleared                     |
| D6  | Every action exposed; additive-only contract       | A consumer breaks on an action name it did not expect, if it failed to ignore unknowns                      |
| D7  | Reads are not audited                              | Export is not evidenceable beyond five-minute liveness (§8.2)                                               |
| D8  | `last_used_at` coarsened to five minutes           | Liveness is imprecise; a token used four minutes ago reads as unused since its last write                   |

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
"this domain", never as "this company", and §9's read-only facts view shows patterns rather than
company names so the staff surface does not imply otherwise.

### 12.2 A `facts:write` token is an access-granting primitive at one remove

Bounded by three things, and worth stating together: the labels the token may assert (§5.3), the
rules an operator wrote referencing those labels (§6), and P3 §10.1's guard on what auto-approval may
hand out (§6.2). A deployment with no rule referencing a label cannot be widened by any token.

### 12.3 `meta` becomes a published shape

§7.3 makes action names a public interface. `meta` is the softer half of the same problem: it is
`Record<string, unknown>` today and nothing constrains it per action. A consumer will come to depend
on a key inside it. Not solved here — recorded, because the alternative is to freeze `meta` per
action, which is a larger change to the audit log than D should make.

---

## 13. Deferred

- **The company-cohort axis**, still, and with it a fact that binds to a company rather than a
  domain. §12.1 is the argument for revisiting it.
- **Per-domain token scoping.** Considered and rejected: the allow-list would need maintaining as
  customers are added — exactly the churn the CRM integration exists to remove — so it would be set
  to a universal pattern on day one and mean nothing.
- **Attribute facts with predicates** (`arr >= 100000`). A predicate language is a large permanent
  surface, and every operator-facing form has to render it. Labels are the smallest thing that
  delivers CRM-driven auto-approval.
- **Auditing reads** (§8.2), and with it evidenceable export.
- **Webhooks inbound.** D is polled and pushed to; it does not call out. Egress is A's.
- **Freezing `meta` per action name** (§12.3).

---

## 14. Dependencies

- Phase 2's rules engine — `src/lib/server/access/rules.ts` and `verify.ts`. §6 modifies both.
- The audit log's actor union — `src/lib/server/audit/index.ts`. §8.1 extends it.
- `src/lib/server/ratelimit.ts`, unchanged.
- `src/lib/server/admin/actions.ts` — the action naming convention, for four new names.
- No dependency on A, B or C. D shares the audit log with B as a reader, and neither constrains the
  other.
