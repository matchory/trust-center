# Phase 5a — Analytics and the access report — Design

**Date:** 2026-09-07
**Status:** Approved design.
**Author:** Moritz Friedrich (CISO, Matchory), with Claude
**Governing design:** `docs/superpowers/specs/2026-08-28-trust-center-design.md`, §11 Phase 5
**Related:** `2026-09-04-audit-sink-design.md` (the ledger's other reader),
`2026-09-05-inbound-api-design.md` §7.2 (what the API withholds, and why this surface does not)

Section references of the form "§9.3" are to the governing design unless a document is named.

---

## 1. What this is, and what it is not

The governing design's Phase 5 bundles two unrelated deliveries under one number: analytics over the
audit log, and content operations (owners, review intervals, staleness, certificate expiry). They
share a phase number and nothing else — the first reads `audit_event` and adds no schema, the second
adds columns to the content types and a job, and neither touches the other. **This spec covers the
first only.** Content operations is Phase 5b and needs its own design.

Two of §11 Phase 5's bullets are corrected here rather than implemented.

**"Views" is withdrawn.** The portal records no view events, and every portal page is served
`public, max-age=0, s-maxage=60, must-revalidate` — so a view frequently never reaches the origin at
all. Recording views would mean either accepting counts that undercount by whatever the cache
absorbed, or dropping the caching that §10's stance and the cookie-free guarantee are built on. A
number that is wrong by an unknown factor is worse than no number on a surface an operator uses to
answer questions about their own compliance posture. What replaces it is **demand**: which documents
are most *requested*, from `access_request_document`. That is a signal about what people want, it is
recorded exactly, and it costs nothing.

**"Most-asked questions" moves to Phase 6.** Nothing counts question usage until the answer library
has usage counters. The bullet is not deleted, it is relocated to the phase that can satisfy it.

---

## 2. The constraint that shapes everything

`audit_event` is append-only and never pruned, so **its size is a function of the deployment's age,
not of its activity.** The lesson `AUDIT-COUNT` produced on 2026-09-07 governs this whole subsystem:
on such a table, the only scan you can afford forever is one bounded by a range, never one bounded by
the table.

Therefore **every dashboard figure is bounded by a time window, and the bound is not optional.** The
window is 7, 30 or 90 days, defaulting to 30, and there is no "all time" option on the dashboard.
Each query is a range scan on the existing `audit_event_at_idx`.

The access report (§4) is the one all-time read, and it is bounded differently: by *subject*. Its
cost tracks one company's own activity rather than the ledger's age, which is a bound of the same
kind by a different key.

**No `count(*)` over `audit_event` appears anywhere in this subsystem.** That query was removed from
the audit-sink coverage panel on 2026-09-07 for exactly these reasons; reintroducing it here would
undo that work in a new file.

---

## 3. The dashboard

`/admin`, which is an eight-line stub today. Open to **approver and admin** — an approver working the
triage queue is who benefits most from the funnel, and they already see requester identities in that
queue, so an aggregate tells them nothing new about a person.

Four panels.

### 3.1 Downloads

`document.downloaded` within the window, split public versus gated from the event's own `meta.tier`
and `meta.watermarked`, plus the most-downloaded documents by `meta.documentId`.

The split matters more than the total: a public download is a stranger taking a published document,
and a gated one is a named person exercising a grant. Presenting them as one number would let a
spike in either look like a spike in the other.

### 3.2 The request funnel

Submitted → verified → decided → agreement accepted → first download.

Read from `access_request.status` and `access_grant` rows rather than by replaying events. The rows
carry the current state directly; replaying the log to reconstruct it would be a second
implementation of state the schema already holds, and the two would drift.

### 3.3 Demand

The most-requested documents, from `access_request_document` joined to `document`. See §1 for why
this exists instead of view counts.

### 3.4 Companies

The most active companies in the window, by `requester.company_domain`, each linking to its own page
(§4). Activity means requests filed, grants active, and downloads attributed.

---

## 4. The per-company access report

**Purpose: evidence that leaves the building.** "Here is exactly who at your company accessed which
documents, and when" is what procurement and auditors ask for, and nothing else in the product
produces it. That purpose sets the requirements: complete for its subject, dated, self-describing,
and explicit about its own limits.

Generated from `/admin/companies/[domain]`, **admin only** — an approver may read the page, but a
document that goes to a customer under the organisation's name is generated by an administrator.

**Rendered as a PDF** through the existing `src/lib/server/pdf/layout.ts`, the same engine as the
acceptance record. Reusing it means the report inherits the font-coverage degradation shipped on
2026-09-07 (an unrepresentable name renders as its code points rather than as silent `.notdef`
boxes), and it produces a dated document rather than a spreadsheet that any recipient can edit.

Contents, per company domain, over all time:

- the organisation, the company domain, the generation timestamp, and the deployment's `BASE_URL`;
- each requester at that domain — name, email, first seen;
- each access grant, with its scope, its term, and whether it is live;
- each agreement acceptance, with the template, the version, and the template SHA-256;
- every download, with document, file version, and timestamp.

### 4.1 What the report must say it cannot show

**Erasure clears `actor_id` but leaves the event**, and it empties the requester's `company_domain`
(`src/lib/server/purge.ts` sets `email` to a non-colliding placeholder, `name`, `company` and
`company_domain` to `''`, and stamps `purged_at`). Two consequences follow, and the report depends on
both being true:

1. An erased requester **leaves the company entirely** — they no longer match the domain, so they are
   absent from the report rather than present as a blanked row.
2. Their downloads **remain in the ledger** with a null `actor_id`, so they are attributable to no
   requester and therefore to no company.

**The mechanism that actually does (1) is the `company_domain` filter, not the `actor_id` nulling.**
`companyDetail`'s `requesters` query filters on `requester.company_domain`, and an erased requester's
is `''` — so they never make it into the `ids` list `companyDetail`'s `grants` and `downloads` queries
are built from in the first place, whatever their `actor_id` says. The nulled `actor_id` in (2) is an
independent, second guarantee: it is what stops an erased requester's *own past downloads* from
re-attributing to them if `ids` construction is ever loosened — say, to look a requester up by email
rather than by domain membership — and it currently does no work `company_domain` is not already
doing. Worth writing down, because a comment crediting the wrong mechanism is how someone later removes
the filter that is doing the work.

Together: the global download total is unchanged by an erasure, and the company's attributed total
drops. That is by design — the event is the compliance record and the identity is the personal data —
but a recipient who counts rows will find the per-person figures do not sum to the total, and will
conclude the record is unreliable unless the document says otherwise. **The report states this in
words**, without a count of erased requesters: such a count is itself information about people who
asked to be forgotten.

It also states that it reflects the ledger at generation time, and names the window it covers (all
time, for this company).

---

## 5. CSV export

Separately and much more simply: the existing `/admin/audit` page gains a CSV export honouring the
filters currently applied, admin only, matching that page's existing gate.

This is what §11's "CSV export" asks for. It is deliberately *not* the access report: a bare CSV has
no provenance, no date, and no statement of scope, and calling one evidence would be a category
error.

---

## 6. Shape

One module, `src/lib/server/analytics/`, exposing:

| Function | Bound | Feeds |
| --- | --- | --- |
| `downloads(db, window)` | time | §3.1 |
| `funnel(db, window)` | time | §3.2 |
| `demand(db, window)` | time | §3.3 |
| `companies(db, window)` | time | §3.4 |
| `companyDetail(db, domain)` | subject | §4 |

Routes: `/admin` (dashboard), `/admin/companies/[domain]` (page and report action),
`/admin/audit` (CSV export added).

### 6.1 Two properties to write down, so nobody "fixes" them later

**This surface reads the ledger directly and therefore sees fields withheld from `activity:read` and
from event egress.** That is correct and deliberate. The withhold list
(`WITHHELD_META_KEYS`, inbound-API spec §7.2) exists to stop a third party's automation enumerating
staff from refused logins; the admin area is behind a staff session and is precisely who those
fields were kept for. A future reader who applies the withhold list here would be removing data from
the only reader it was preserved for.

**Any new event needs its `meta` keys declared in `META_KEYS`.** The freeze drops undeclared keys and
records their names. This subsystem is expected to add no events at all — it reads — and if that
changes, the declaration is part of the change.

---

## 7. Testing

- **Integration, per query.** Each function against seeded data, including the **window boundary**:
  an event one second outside the window is excluded. Cleanup scoped to the rows each file created.
- **The erasure test, which is the one that matters.** Purge a requester, then assert all three of
  §4.1's consequences: the company page no longer lists them at all, the global downloads total is
  *unchanged*, and the company's attributed total drops by exactly that requester's downloads. This
  proves the erasure path actually reaches this surface rather than assuming it, and it pins the
  discrepancy as intended behaviour rather than as a bug somebody will later "fix".
- **E2E.** The dashboard renders for an approver; the report button is absent for an approver and
  present for an admin; a generated report's extracted text carries the company domain and the scope
  statement.
- **Plans and measurement.** The spec records `EXPLAIN (ANALYZE, BUFFERS)` output for each query at a
  realistic ledger size before the work is called done, in the manner of the audit-sink work. If any
  dashboard query exceeds **50 ms** at 2,000,000 events within a 30-day window, that is the signal to
  revisit §8's deferred rollup — not taste.

### 7.1 Measured, 2026-09-07

A throwaway database, migrated and dropped afterwards, seeded with 2,000,000 `audit_event` rows —
inserted in ascending `at` order so physical position tracks time the way a real append-only ledger's
does (a first attempt that let `at` and insertion order diverge measured Heap Blocks in the tens of
thousands for an 82,000-row window and was discarded as unrepresentative). Alongside it: 200
documents, 55,000 requesters, 150,000 access requests, 300,000 `access_request_document` rows, and
40,000 access grants, so every join a dashboard query makes lands on comparable volume rather than an
otherwise-empty table. One domain, `megacorp.example`, holds 5,000 of the 55,000 requesters and a
concentrated share of the downloads — unambiguously the busiest company, and `companyDetail`'s
subject below. Default `postgres:18-alpine` settings throughout (`work_mem` 4 MB, `shared_buffers`
128 MB) — the same defaults `compose.dev.yaml` ships, and what an operator who has not tuned Postgres
runs with.

`EXPLAIN (ANALYZE, BUFFERS)`, each at a 30-day window:

| Function | Statement | Shared buffers (hit + read) | Disk-spill temp | Execution time |
| --- | --- | --- | --- | --- |
| `downloads` | totals | 3,257 | — | 17.9 ms |
| `downloads` | top 10 | 3,287 | 2,581 | 40.3 ms |
| `downloads` | **total** | 6,544 | 2,581 | **58.2 ms** |
| `funnel` | requests | 60 | — | 1.4 ms |
| `funnel` | grants | 455 | — | 4.4 ms |
| `funnel` | **total** | 515 | — | **5.9 ms** |
| `demand` | (single statement) | 3,971 | — | **26.4 ms** |
| `companies` | (single statement) | 5,712 (+888 written) | 4,012 | **172.7 ms** |
| `companyDetail` | requesters | 898 | — | 3.6 ms |
| `companyDetail` | grants | 1,350 | — | 7.2 ms |
| `companyDetail` | downloads | 64,780 (+190 written) | 4,205 | 238.9 ms |
| `companyDetail` | **total** | 67,028 | 4,205 | **249.8 ms** |

**Three of the five exceed 50 ms.** `downloads` at 58.2 ms — marginally, and only once its two
sequential statements (§3.1 issues them one after the other, not concurrently) are summed; each alone
is under 50 ms. `companies` at 172.7 ms. `companyDetail` at 249.8 ms, almost all of it inside its one
download-attribution statement.

`companyDetail`'s downloads query is the sharpest finding: at 2,000,000 rows it runs a **Parallel Seq
Scan of the whole table**, not the subject-bound read §2's and §4's comments describe it as. Postgres
does not use `audit_event_actor_idx` (on `actor_type, actor_id`) to seek the busiest company's 5,000
requester ids; it reads and filters every row instead. `companies` spends most of its 172.7 ms sorting
all 55,000 requesters and ~74,000 matching download events for a merge join, because `requester` carries
no index on `company_domain` — the column §3.4's `GROUP BY` and both its joins rest on.

Per this section's own rule: **this is reported rather than optimised.** Whether to build §8's
deferred rollup, add an index, or accept the cost at today's volume is a decision for the repository
owner, not one this task makes for them.

---

## 8. Deferred, with the argument

- **A rollup table maintained by a job.** Date × action × company aggregates would make reads O(days)
  and long ranges cheap. It also needs a migration, a job, a backfill, and an invalidation story for
  erasure — and it **duplicates activity data outside the erasure path**. Per-company may not be
  personal data; per-requester certainly is, and that boundary is one product request away. It puts
  staleness on a compliance surface for a volume no deployment has yet. The threshold that would
  change this answer is in §7.
- **Materialised views.** `REFRESH MATERIALIZED VIEW` re-reads the whole ledger on every refresh,
  which is the cost this design exists to avoid, and it cannot be expressed in Drizzle.
- **Per-requester analytics.** The dashboard aggregates by company, never by person. A per-person
  activity view is a surveillance surface with a much higher bar, and the triage queue already shows
  an approver what they need about an individual request.
- **Scheduled or emailed reports.** The report is generated on demand by a person who is accountable
  for it. Mailing one on a schedule sends personal data to an address nobody re-checked.
- **Content operations** (owners, review intervals, staleness, certificate expiry) — Phase 5b.
- **Most-asked questions** — Phase 6, which is what can count them.

---

## 9. Decisions

| | Decision | Why |
| --- | --- | --- |
| A1 | Views are withdrawn; demand replaces them | The portal is cached and records no views; a count wrong by an unknown factor is worse than none (§1) |
| A2 | Every dashboard query is time-bounded, with no all-time option | On an append-only table the affordable scan is bounded by a range, not by the table (§2) |
| A3 | Live queries, no rollup | No deployment has the volume; a rollup duplicates activity data outside the erasure path (§8) |
| A4 | Dashboard for approver and admin; report for admin only | An approver already sees identities in the queue; a document leaving the building is an administrator's act (§3, §4) |
| A5 | The report is a PDF, not a CSV | Evidence needs a date, a scope and provenance; it also inherits the record engine's font degradation (§4) |
| A6 | CSV export is a separate, smaller thing on the audit page | §11's other bullet, and not evidence (§5) |
| A7 | The report states that erasure leaves totals and removes attribution | Otherwise a recipient counts rows and concludes the record is unreliable (§4.1) |
| A8 | This surface does not apply the API's withhold list | It is the reader those fields were preserved for (§6.1) |

---

## 10. Staging

Four surfaces, in an order where each is useful on its own and none blocks the next:

1. **The analytics module and the dashboard** (§3, §6). The largest single gain — `/admin` stops
   being a stub — and it needs no new route beyond the one that exists.
2. **The company page** (§3.4, §4 minus the PDF). The drill-down, as a screen. Useful immediately,
   and it is what the report is rendered from.
3. **The access report** (§4). The PDF, its scope statement, and §4.1's wording.
4. **CSV export** (§5). Independent of all three; can land at any point.

Steps 1 and 2 are read-only over existing tables. Step 3 is the only one that produces an artifact
somebody sends to a third party, and it is where review effort belongs.
