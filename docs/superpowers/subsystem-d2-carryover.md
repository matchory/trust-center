# Inbound API subsystem D2 — labels, facts and the rule change — Carry-over

**Date:** 2026-09-06
**Branch:** `feat/inbound-api-d2`, 19 commits from `c3ac6fe`
**Spec:** `docs/superpowers/specs/2026-09-05-inbound-api-design.md` (§4, §5, §6, §9's label and
facts surfaces, §12.2's containment and §12.4's `meta` guard) — **amended by this delivery, see §2**
**Plan:** `2026-09-05-inbound-api-d2.md` — deleted 2026-09-06 once executed; recoverable from git history
**Ledger:** `.superpowers/sdd/2026-09-05-inbound-api-d2/progress.md`

Records what this subsystem decided against its own plan, what it measured, and the defects it left
standing — in the shape `subsystem-d1-carryover.md` uses. D2 is the write half of the inbound API:
the label vocabulary, the declarative fact assert, the rule change that consumes facts, the
acceptance path's refusal to consume them, and the two admin surfaces. **D1 — tokens, the guard, the
activity window and the read ledger — shipped separately and nothing in it was rebuilt here.**

Two things in this document are corrections to written records rather than notes about code: §2.1
and §2.2 are amendments to the spec, which was wrong, and §5.7 is a claim D1 published that was
false. Both were caught by review inside this branch, and both would have been inherited silently.

---

## 1. The thing to read first: `domainIsRuleMatched` is label-blind on purpose

`src/lib/server/nda/acceptance.ts` and `src/lib/server/access/rules.ts` treat a label-gated rule
differently, and the difference looks exactly like an oversight somebody forgot to clean up:

- `decideFromRules` **filters out** rules whose label requirement is unmet, then honours whichever
  rule wins. A rule whose label *is* asserted decides like any other rule.
- `domainIsRuleMatched` reads no labels at all, and refuses any rule carrying a label requirement —
  satisfied or not.

**Sharing the filter between them is the change to be most careful about in this subsystem.** It
would be a two-line diff, it would make the two functions agree, every test that exists would go on
passing if the shared filter were written label-aware, and it would be wrong.

The two functions ask different questions of the same table. `decideFromRules` asks *what should
happen to this request now* — a live fact may legitimately answer that, which is the entire point of
`facts:write`. `domainIsRuleMatched` asks *has an operator stated that this is a company we deal
with*, and it is reached from `narrowByAgreements` on every gated download and from `activateGrants`,
which starts a grant's term clock. Wire a label read into it and asserting a label activates an inert
grant, while retracting one removes documents from a live grant mid-term — a third party editing a
CRM record silently changes what a signed NDA covers. Spec §5.4's claim that facts never recompute a
decision is true only because §5.6 makes it true here.

The docstring on that function is the longest in the subsystem for this reason, and Task 4's review
added two things to it that are worth repeating here. First, it now names `decideFromRules`
explicitly, because a reader arriving from `rules.ts` — where a label-met rule *is* honoured — needs
the back-reference to know the inconsistency is deliberate. Second, the narrowing is structurally
sharper than "label-gated rules are skipped": `decideFromRules` drops label-unmet rules *before*
matching, so a lower-priority rule can win, whereas `domainIsRuleMatched` keeps every rule as a
candidate and rejects only if a label-gated one wins. A high-priority label-gated rule therefore
shadows an unconditional `auto_approve` beneath it and yields `false` here where `decideFromRules`
with the label met would approve. Still strictly narrowing, still impossible for a pre-D2 rule set,
so the safety claim stands — but the two disagree in more configurations than a reader would guess,
and a reader who discovers that on their own will read it as the bug it is not.

`domainScopeWidens` exists as an export for one reason: to make that property assertable directly
rather than inferred from a download that did not happen.

---

## 2. The rulings that changed what shipped

Fourteen rulings are in the ledger. Rulings 5, 6, 11, 13 and 14 changed behaviour or left something
standing; 1 and 2 corrected defects in the plan before a line was written. The rest are recorded
there and were procedural.

### 2.1 Ruling 5 — spec §6.2 was wrong, and the fix generalises beyond `deny`

The spec said a filtered-out `deny` that *would have won* degrades to `review`. The plan implemented
exactly that, by comparing against the **unfiltered** contest. Task 3's review found two holes and
proved both by running the real module rather than arguing:

1. **A filtered rule can mask the refusal.** `p10 review requires PARTNER` (unasserted),
   `p20 deny requires SANCTIONED`, `p30 auto_approve`. The unfiltered winner is p10, so the deny
   never registers as "would have won". With `sanctioned` asserted the decision is `deny`; retract it
   and it is `auto_approve` — the CRM-syncs-an-empty-set widening §6.2 exists to prevent, walking in
   through the door §6.2 left open.
2. **`review` is a refusal too.** `p10 review requires A`, `p20 auto_approve`. Retracting `A` turns
   `review` into `auto_approve` and removes the human from the loop.

§6.2's own rationale — retracting a label must never widen access — was always more general than the
rule written beneath it; it reasoned only about `deny` because it only ever compared approve against
deny. So the code implements the general rule: actions are ordered `deny < review < auto_approve`,
and the decision degrades to `review` when a filtered rule matched the domain, is strictly stricter
than the winner, and would beat the winner head-to-head. A pairwise head-to-head suffices because
`matchRule`'s comparator is lexicographic and its fold is a pairwise maximum; ties resolve toward
degradation.

**Cost if wrong:** more requests reach a human than the spec's literal text asked for. That is the
direction the spec chooses everywhere else it is uncertain, and every instance is visible to an
operator in the decision event's `labelFiltered`.

**What made it safe to accept:** the re-reviewer ran the current tests against the pre-fix module and
got exactly the two new cases failing, diffed the seven original cases and found additions only, and
brute-forced the question — every label set against every strict subset over rule universes of size 2
to 5, roughly 900k comparisons — finding **0** retraction-widenings after the change against
**36,680** before it.

The spec now carries this as an amendment dated 2026-09-06, with its heading changed from "a
filtered-out `deny`" to "a filtered-out refusal". A carry-over note would not have been enough: the
spec is the binding authority, and a later reader implementing from it would have re-derived the bug.

### 2.2 Ruling 6 — the tier axis still widens, and it is a spec residual, not a fix

Ordering the actions closes the action axis completely and does nothing for tiers:

```
priority 10   *.acme.example   auto_approve   tiers: []            requires: customer
priority 20   *.acme.example   auto_approve   tiers: ['request']
```

Retract `customer` and the blanket over `request` appears. Nothing in §6.2 fires — both rules are
`auto_approve`, so the filtered one is not *stricter*. Verified byte-identical before and after
Task 3's fix, so the fix neither introduced nor missed it: this is §6.1's approve-direction
fall-through, which the spec argues for at length, seen from the tier axis.

**Not fixed, deliberately.** Ruling 5 ordered three actions — a total order and a mechanical change.
"Did the winner grant something the filtered rule would not have" is a partial order over tier sets,
and degrading on it changes behaviour §6.1 endorses in configurations an operator may have written on
purpose. Inventing that inside a fix round is a design decision made where nobody can see it.

**Cost if wrong:** an operator who writes a label-gated narrow `auto_approve` above a broad
unconditional one gets more tiers on retraction than on assertion. Bounded by P3 §10.1's
`blanketNeedsAHuman`, which sends any agreement-gated blanket to a human regardless of which rule
minted it — so what is actually exposed is a blanket over a tier with no agreement attached, which is
a tier the operator already decided a stranger may take without one. Recorded as spec §6.5 and as
operator guidance in `docs/self-hosting.md` §14.

### 2.3 Ruling 11 — stop fixing foreign keys one failure at a time

Three separate times in this subsystem an integration file failed because a test's cleanup deleted a
parent row while another file's leftovers still referenced it, and three times the fix was to patch
whichever FK the last failure happened to name: `staff_user` at Task 7 Step 0, `domain_label` in Task
7's fix round, `api_token_read` in Task 8's. Each fix was correct. Each left the next one armed. The
one after that passed only because vitest's default sequencer orders files by size descending and the
offending file happened to be the smallest in the suite — three green runs said nothing about it.

The ruling: enumerate every FK onto the tables a reset deletes and close all of them at once, and
prefer deletes **scoped to the rows the file created** over unscoped table-wide deletes. The scoped
form is what `facts.test.ts` already used and what the new files adopted.

**Cost if wrong:** a scoped cleanup that misses a row leaves data behind, which is inert. An unscoped
one that deletes a row another file needed is not. That asymmetry is the whole argument.

**What this cost before it was ruled on:** roughly 15 minutes and 139k tokens of one implementer's
session chasing an intermittent failure it did not cause, a controller conclusion offered on the
strength of a single green run and later retracted (§4.4), and three fix rounds.

### 2.4 Ruling 13 — a coverage guard that ships blind is worse than no guard

Task 12's `meta`-key snapshot test was specified as a source scan for `identifier:` pairs inside the
literal passed to `recordEvent`. The reviewer mutated the branding editor to publish a key literally
named `contactEmail` and the guard stayed green. An AST sweep then found three blind forms rather than
one — shorthand properties (`{ email, groups }`), computed keys, and `meta` passed as a non-literal
variable — covering roughly **25 published keys the approved list never named**.

A guard that asserts coverage it does not have is the one thing a coverage guard must not be, because
it licenses the next key. The scanner was rewritten on the TypeScript AST inside the task rather than
deferred: `typescript` is already a dependency, so the rewrite added none, and the task was not done
without it.

The rewritten guard fails on any `meta` expression it cannot statically resolve unless that call site
is named in an approval list carrying what it publishes and why. Renaming `recordEvent` trips an
empty-scan guard, so a rename cannot quietly turn the scanner into a no-op.

### 2.5 Ruling 14 — and it is still blind over nine content editors

Proven, not suspected: `APPROVED_UNRESOLVED`'s entry for `src/lib/server/admin/actions.ts` approves
whatever the nine content editors' Zod schemas contain. Adding `contactEmail: optionalText` to the
subprocessors schema publishes it to `activity:read` and the test still passes. **Key-level protection
over those nine editors is nil.**

Accepted rather than fixed. Closing it means statically resolving arbitrary Zod schemas at test time,
which is a larger piece of work than the guard it would protect. What the rewrite did buy is real and
is the point: that call site went from **invisible** to **named and explicitly approved**, so the next
reader sees a deferral instead of nothing.

The condition attached to accepting it was that nothing may claim it is covered. Hence §5.1 below,
the amendment to spec §12.4, the note to operators in `docs/self-hosting.md` §14, and the backlog
entry.

### 2.6 Rulings 1 and 2 — two defects in the plan, closed before implementation

**Ruling 1.** Task 4's first test asserted `labelIdsForDomain(...)` before dispatching to the
predicate under test, importing a module Task 5 had not written yet. Dropped rather than reordering
the tasks: the case inserts the `domain_label` row directly, so the assertion restated its own setup
two statements later. Task 5's own six cases cover that function directly.

**Ruling 2.** The plan gave the three `api.fact.*` events two subject shapes — `asserted` and
`retracted` keyed on the label's id, `deleted` on the `domain_label` row's id, all under
`subjectType: 'domain_label'`. `queryEvents` filters on `(subjectType, subjectId)`, so three actions
about one concept under two shapes silently split one history into two. All three now carry
`subjectType: 'label'`, the label's id, and the pattern in `meta`. The plan had noticed the asymmetry
and argued for it, which is not the same as it being right.

**Cost of Ruling 2, carried:** "what happened to `acme.example`?" is now answered by reading `meta`,
which `queryEvents` cannot filter on. Recorded here rather than solved with an index nothing has asked
for.

---

## 3. Deviations from the plan

Every one of these is a place the plan — written by the controller — was wrong and the implementer or
reviewer was right. They are listed because that is the honest record, and because the pattern in them
is worth seeing: four of the five are claims about behaviour that were written from memory rather than
checked against the thing itself.

### 3.1 `ON DELETE RESTRICT` raises `23001`, not `23503`

The brief had `deleteLabel` catching `23503` (`foreign_key_violation`). An **explicitly declared**
`ON DELETE RESTRICT` raises `23001` (`restrict_violation`); `23503` is what the default `NO ACTION`
raises. `deleteGroup` in `src/lib/server/access/groups.ts` already matched both, with a comment saying
why, and had done so since before D2. The implementer found it, the reviewer confirmed it empirically
rather than on the report, and `labels.ts` now mirrors the precedent including its comment.

Had it shipped as briefed, deleting a label a rule depends on would have returned a 500 instead of the
"an access rule still requires this label" message the admin page renders.

### 3.2 The FK test asserted Postgres's other phrasing

The same confusion one layer up. Task 1's test asserted the error text `violates foreign key
constraint`, which is the `NO ACTION` phrasing; the constraint the brief itself specifies is
`RESTRICT`, which Postgres phrases `violates RESTRICT setting of foreign key constraint`. The
implementer narrowed the assertion to the substring common to both rather than weakening the schema —
the right direction, since the schema's `RESTRICT` is what spec §9's refusal rests on. Sent to the
reviewer to judge independently, because a narrowed assertion can equally be one that no longer pins
anything; it still discriminates, being paired with an exact match on the constraint name and a
`rejectionCause` helper that throws if the delete succeeds.

The brief also said the migration carries four foreign keys. It carries five — `api_token_label` has
two of its own and was counted once.

### 3.3 `decideFromRules`' third argument broke `nda/acceptance.ts`, one task early

`RuleForMatching` gains a **required** `requiredLabelId`, and `acceptance.ts` builds that shape from
its own projection. So `pnpm check` fails there the moment Task 3 lands — not at Task 4, where the
plan puts that file. The pre-flight scan missed it because it looked for shared *files*, and this is a
shared *type*.

Making the field optional instead would have been worse: `undefined` is not `null`, so
`rule.requiredLabelId === null` would be false for an omitted field and every rule would read as
label-gated. Fail-closed, but for the wrong reason and invisibly. Task 3 added the column to
`acceptance.ts`'s select projection only — the minimum to compile — and Task 4 still owned the
predicate.

### 3.4 The `labelFiltered` assertion could not pass as written

Task 8's brief asserted `labelFiltered` equals `[denyId]`. The fixture's own rule and the test's deny
rule share the unmet label, so the array genuinely holds two ids and the literal could never pass. The
implementer weakened it to `arrayContaining([denyId])` and said so; the reviewer refused the weakening
and tightened it instead, to `arrayContaining([ruleId, denyId])` plus a length check — order-independent,
because the rules are selected with no `ORDER BY` and an ordered literal would be latently flaky, and
still pinning the set rather than one member of it.

### 3.5 The plan's `meta` scanner design could not do its job

§2.4 above. The scanner was specified as a source scan and had to become an AST walk inside the task.

### 3.6 Added beyond the plan

- **A suite-hygiene commit before Task 7's own work** (`2651298`), reverting cleanly on its own. See
  §2.3.
- **`nav_labels` / `nav_facts` entries and the pages behind them** are in the plan; what is not is the
  mid-flight warning to Task 11 about `DataTable`'s test-id composition (Ruling 12), sent while it was
  running rather than left for its review to find. It arrived in time and the trap did not recur.
- **`admin_fact_asserted_at`**, added in Task 13. The facts table's date column reused
  `m.admin_token_created()` — a string written for the tokens page, semantically adjacent and not
  what it says. Two message files and one prop.
- **`meta` for the rule `remove` action gained `requiredLabelId`**, listed individually per that
  action's existing pattern. Not asked for; it keeps the deleted-rule trail as complete as the
  created/updated events, and it is a uuid rather than personal data. Flagged by the implementer as a
  deviation rather than slipped in.

---

## 4. Measurements

- **Suites at the close of the branch**, all green: **425 unit** across 49 files, **477 integration**
  across 49 files, **115 e2e**, `pnpm lint` clean, `pnpm check` **0 errors / 0 warnings over 2804
  files**, and `pnpm build` exits 0 under `env -i` — the CI property that the build needs neither
  secrets nor a database. D1 closed at 408 unit, 449 integration, 112 e2e; B2 at 397 / 429 / 106.
- **D2's own tests:** 17 unit (5 `patternsOverlap`, 9 rule-label decision, 1 `meta`-key guard, 2
  `RULE_PATTERN` containment), 28 integration (10 label store, 9 fact store, 6 rule-label decision and
  the §5.6 acceptance predicate, 3 token-label authority), 3 e2e. The arithmetic closes: +17 unit,
  +28 integration, +3 e2e.
- **The brute-force check behind Ruling 5:** every label set against every strict subset over rule
  universes of size 2 to 5, ~900k comparisons. 36,680 retraction-widenings before the fix, 0 after —
  on the action axis. The tier axis (§2.2) is outside that count.
- **The `meta` guard's reach:** it resolves every `recordEvent` call site in `src/` except six, which
  are named in `APPROVED_UNRESOLVED` with what each publishes. One of those six covers nine content
  editors (§2.5).
- **CI cost: none.** No new container, no new dependency, no new job. The AST scanner uses the
  `typescript` package the repo already builds against.

---

## 5. Defects and costs left standing

### 5.1 The `meta` guard blanket-approves nine content editors' schemas

Ruling 14, restated because it is the largest thing left open. `APPROVED_UNRESOLVED`'s entry for
`src/lib/server/admin/actions.ts` covers `saveMetaAction`'s default `meta`, which spreads whatever
schema each caller passes. The nine callers are the editors for **agreements (`nda_template`),
documents, FAQ answers, certifications, controls, subprocessors, updates, groups (`access_group`) and
rules (`access_rule`)** — the last two through `saveMeta`.

Key-level protection over those nine is **nil**. A field added to any of those Zod schemas is
published to every `activity:read` holder and no test fails. None of those schemas carries personal
data today — every field is content that is already public on the portal, or configuration — but that
is a property of what they happen to contain, not something the guard enforces.

This is written down rather than covered, which is the whole value of the fix: the call site is named
and explicitly approved, so the next reader sees a deferral. Closing it means statically resolving Zod
schemas at test time. Backlogged.

### 5.2 `ruleSchema.note` puts 500 characters of operator free text into `meta`

`src/lib/server/access/rules.ts` — the note field is published through both the approved `note` key
and the `rules/new` spread, so it reaches `activity:read` verbatim. It is operator-authored and
pre-exists D2, which is why it was not changed here. Worth knowing before somebody writes a customer's
circumstances into a rule note.

### 5.3 The tier-axis widening

§2.2. Spec §6.5 and `docs/self-hosting.md` §14 both carry it. Open until a delivery settles whether
tier sets should degrade a decision the way actions now do.

### 5.4 `labelIdsForDomain` reads the whole `domain_label` table

`src/lib/server/access/labels.ts` selects every row and matches patterns in TypeScript, because
`patternMatches` is the matcher `matchRule` uses and a SQL rewrite would be a second implementation of
"which pattern matches" that can drift from it — the same argument `domainIsRuleMatched` makes for
reusing `matchRule`. It is on the **verification path**: every access request evaluation reads it.

Sound at the table sizes this product implies — facts are per customer domain, and an operator writes
a rule per domain regardless — and it will not stay sound if a CRM ever syncs tens of thousands of
domains. The fix when it is needed is an indexed exact-match query for the domain plus its parent
wildcard, which is two lookups rather than a scan, at the cost of encoding the match rule twice.

### 5.5 `nda-delivery.test.ts` still deletes whole tables

`tests/integration/nda-delivery.test.ts`'s `reset()` ends with unscoped `db.delete(...)` calls over
shared tables, and runs them in both `beforeEach` and `afterAll`. **This file caused three separate
order-dependent failures in this subsystem** (§2.3), cost two implementers real time, and is still
unscoped: it got the missing child-table deletes in the correct order and nothing more.

The deletes predate D2 — D1 introduced `api_token` and its FK, the unscoped delete is older — and
rewriting them to scoped deletes is a real refactor of a file no task in this plan owned. Whoever
touches that file next should do it. Until then, **every new table carrying an FK onto `staff_user`,
`api_token` or `label` re-arms this**, and it will present as an unrelated suite breaking.

### 5.6 `mail-queue.test.ts` has an order-sensitive span assertion

`tests/integration/mail-queue.test.ts` accumulates spans in a module-level `recordingSpans()` and
asserts a count over them, so the assertion depends on intra-file test order. It surfaces only under a
combined file-and-test shuffle, is unrelated to anything D2 touched, and was left alone. It is the
second instance of the same class as §5.5: a test whose passing depends on order nobody declared.

### 5.7 D1's carry-over and `self-hosting.md` claimed something false, and it is now corrected

Both said per-person attribution "is not available over this API at all". True of the **columns** —
`ip`, `ua` and `actor_id` are genuinely absent from `api/activity.ts`'s projection — and false of
**`meta`**, which is selected as `meta::text` and returned verbatim with no action allow-list. An
`activity:read` holder polling `?action=staff.login.denied` receives `{oidcSub, email, groups}`: a
named person and their IdP group memberships, written deliberately at
`src/routes/auth/callback/+server.ts` because a refused sign-in is exactly the event an access review
must be able to attribute.

Nobody reconciled the callback's deliberate choice with D1 making `meta` token-readable. The CLAUDE.md
invariant is **not** breached — it governs requester personal data, and this is staff data — but D1's
published claim was.

**Operator decision: correct the documents, do not narrow the API.** The projection is shipped
behaviour; narrowing it mid-plan would need its own tests and would silently drop events a consumer
may already poll for. `subsystem-d1-carryover.md` §1 and `docs/self-hosting.md` §14 now say what is
true, in operator-facing terms, on the reasoning that whoever decides who holds an `activity:read`
token needs to know it before they issue one.

### 5.8 A fact outlives the token that asserted it

Revoking a token stops it writing and retracts nothing it already wrote. That is why `/admin/facts`
has a delete, and why the operator documentation tells an operator to go and look at what a
compromised token left behind. Deliberate — a fact is state, and a state store that empties itself
when a credential rotates is a worse failure than one that does not.

`domain_label.asserted_by` is provenance-of-origin only: `toInsert` skips labels already held, so the
column freezes at whichever token first asserted a label and is never updated when a different
authorised token re-asserts it. The audit log is the authority for who asserted a label most recently.

### 5.9 `domain_label.asserted_by` carries no explicit `onDelete`

It defaults to `NO ACTION`. Never exercised, because `api_token` rows are soft-deleted via
`revoked_at` and never removed (spec §3.3). Noted rather than changed.

### 5.10 Which integration files scope their cleanup, and which do not

`rule-label-decision.test.ts` used to leave `access_rule` and `label` rows behind; `93df72b` fixed it
by tracking every `label`/`api_token` row the file creates (`createdLabelIds`, `createdTokenIds`) and
deleting exactly those — children before parents — in both `beforeEach` and `afterAll`, plus a
wholesale `access_rule` delete it shares by agreement with `access-verify.test.ts` (both files mutate
that table and both clear it unconditionally). That leak is closed.

`labels.test.ts` scopes only what it tracks: `createdRuleIds`, deleted in `afterAll`. It does not track
the `label` or `api_token` rows its own `seedLabel`/`seedApiToken` helpers create, so those leak for the
run's remainder — the file that actually leaves rows behind now, not the one §5.10 used to name.
`api-reads.test.ts` leaks further still: its `afterAll` only closes the connection, so every `api_token`,
`staff_user` and `api_token_read` row it creates survives.

`nda-delivery.test.ts` is the only file that sweeps the D1/D2 tables wholesale — `domain_label`,
`api_token_label`, `api_token_read`, `api_token`, then `staff_user`, in that order, in both `beforeEach`
and `afterAll`. The order is correct (children before the parents `api_token.created_by`,
`domain_label.asserted_by` and `api_token_read.token_id` reference with no cascade) but load-bearing,
not incidental: its own comment records that the order matters *because* `labels.test.ts` and
`api-reads.test.ts` leave rows behind, so whichever file vitest happens to run first inherits whatever
the previous ones left, and a wrong delete order there raises a 23503 the moment a leaked child still
references a row the sweep is about to remove.

This holds only as long as `nda-delivery.test.ts`'s fixed list of five tables covers every table with a
NO ACTION or RESTRICT foreign key onto `api_token` or `staff_user`. A single new such table — added by
a future migration and populated by some file that does not scope its own cleanup — reopens the same
class: `nda-delivery.test.ts`'s `reset()` would still delete `api_token`/`staff_user` unconditionally,
now leaving a live reference in the table nobody swept, and the 23503 lands on whichever file's rows
happen to sit in front of it.

### 5.11 The two new e2e specs delete shared rate-limit rows

`tests/e2e/facts.spec.ts` deletes rate-limit rows from a worker that may be running concurrently with
others, copying `request.spec.ts`'s existing precedent. Safe today because no e2e asserts a 429.

---

## 6. What a later reader does not have to rediscover

- **`DataTable` composes its test ids as `{testIdPrefix}-{row.id}`, with no `-row-` segment.** The
  tokens page renders `token-<id>`, not `token-row-<id>`. This was a Critical in Task 10: the page
  looked right, the implementer's report correctly said all five test ids were present, and the fifth
  was the one a shared component builds from props rather than one written out literally. If the
  contract is `label-row-<key>`, the prop is `testIdPrefix="label-row"`. **Check what a shared
  component emits, not what the call site intends.**
- **Reading a diff tells you what the code says, not what it does.** Twice in this subsystem a
  conclusion was offered that had not been earned: an intermittent failure called "not reproduced" on
  the strength of one green run (it reproduced at roughly 1 run in 3), and a stalled implementer's
  four edits inspected, judged correct and endorsed — after which a verification pass found a
  deterministic failure in them, because `cleanupCreated()` deleted `label` rows before `beforeEach`
  deleted the `access_rule` rows referencing them under `RESTRICT`. Run it.
- **`fail()` in an admin action needs `fail<AdminActionFailure>()`.** A bare `fail()` narrows the
  union and drops `message`, which is what `duplicateFail` returns.
- **A `DataTable` row's `id` is a display key, not necessarily a uuid.** The labels page maps `id` to
  the label key to satisfy a test-id contract and carries the real uuid as `recordId` for the delete
  form, which is what the route's `z.string().uuid()` needs. Both halves have to move together.
- **Postgres reports an explicit `ON DELETE RESTRICT` as `23001`**, and a default `NO ACTION` as
  `23503`. Catch both; `deleteGroup` is the precedent.
- **Enumerate the referencing set before writing a test cleanup.** Three tables reference `api_token`
  (`api_token_read` and `domain_label.asserted_by` with no cascade, `api_token_label` with one), and
  `access_rule.required_label_id` references `label` under `RESTRICT` — so `access_rule` must be
  deleted before the labels its rules point at. Patching one FK per failure took three rounds and
  three implementer sessions.
- **`vitest` orders files by size descending by default.** A suite that passes because of that
  ordering passes for no reason at all; `--sequence.shuffle` is what tells you.
- **A label key is `^[a-z0-9][a-z0-9_-]*$` — no dots.** It travels in a JSON body and lands in `meta`,
  and a key that needs quoting in either is a key somebody gets wrong once.
- **A bare domain does not match its own wildcard**, in rules and in facts alike. `acme.example` and
  `*.acme.example` are different patterns and neither implies the other. The facts page warns when a
  fact matches no rule, which is the surface built for exactly this mistake.
