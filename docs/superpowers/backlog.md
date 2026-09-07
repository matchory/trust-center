# Backlog

Everything known, open, and not owned by an active plan. This is the single list.

**Where the rest of the record lives.** The twelve phase and subsystem carry-over documents were
consolidated into this file on 2026-09-06 and then deleted: everything still actionable is below,
the standing design constraints live in the specs that own them (`specs/` — cited from code
comments as `spec §6.5` and the like), the gotchas that cost real time are in `CLAUDE.md` under
*Things that have already cost somebody a day*, and the narrative of how each delivery went is in
the git history that still holds all of it.

**What belongs here.** An item lands here when somebody has to *do* something. Decisions taken
deliberately, findings knowingly not taken, and measurements at a phase's close are not tasks;
copying them here would bury the ones that are.

Items leave *Open* by being done, or by being written into a spec or plan that owns them.

---

## A note on this file's own reliability, 2026-09-07

The previous revision opened by claiming that *"every item was verified against the code on
2026-09-06 rather than transcribed."* **That claim did not hold, and it is worth more as a lesson
than the items it covered.** Clearing the list on 2026-09-07 found four entries describing work that
had already shipped:

| Entry | Actually shipped in |
| --- | --- |
| `AGREEMENT-PROBE` | `538aaac`, 2026-09-01 — five days before the verification pass |
| `GRANT-COUNT` | `2cb288e`, 2026-09-01 |
| `VERSION-BODY` | `58f7948`, 2026-09-01 |
| `UPLOAD-E2E` | `db401cb` / `dacc7e8` — `tests/e2e/admin-upload.spec.ts` covers every ask |

A fifth, `FONT-COVERAGE`, described the **opposite** of the real defect: it claimed an
out-of-coverage name *failed the download*, when `stampPdf` never threw at all — pdf-lib drew
`.notdef` and wrote U+FFFF, so the name was mangled *silently*, which is the failure spec §6.4
actually forbids. Nobody had ever run it; the entry was reasoned about and inherited.

The common thread is that reading code tells you what it says, not what it does — the same lesson
`CLAUDE.md` already records about verification, arriving by a different route. **Two habits follow.**
An entry that has not been probed since it was written is a hypothesis, and should read like one. And
closing an item starts by reproducing it: four of the five would have been caught by a single command.

Everything below was re-verified on 2026-09-07 by running or probing, not by reading. Where an entry
rests on argument rather than a run, it says so.

---

## Open

### Correctness and exposure

**`RATE-PREAUTH` — an unauthenticated `/api/v1` caller consumes no rate-limit slot.**
Every other public surface takes an IP-keyed slot before doing any work; `requireToken` resolves the
credential first, so a caller whose credential resolves to nothing is throttled by nothing.
**Open deliberately, and the reasons are the item** — closing it would be a decision against two
arguments, not a repair.

1. **An IP-keyed limiter buys less here than on the other surfaces.** A malformed credential costs
   nothing (`parseToken` returns before the query) and an unknown one costs a single indexed lookup
   plus a SHA-256 — a plain hash, not a KDF, so there is no computational amplification to bound.
   `consumeRateLimit` is itself an upsert on one row per key, so a pre-auth limiter adds a *write* to
   bound a *read* of the same order. This is a proxy/WAF concern before it is an application one.
2. **IP-keying this surface carries an availability hazard the others do not.** `ADDRESS_HEADER` is
   optional and unset by default, so a deployment behind a proxy without it reports the proxy's
   address for every caller — putting every machine integration into one bucket. At 5/hour on the
   request form that throttles a rare human action; on an API at 120/min it would throttle a
   customer's whole integration estate together.

The third part of this finding was fixed on 2026-09-06: the slot is now consumed immediately after
`resolveToken`, redefining the published budget from *accepted* to *authenticated* calls.
`tests/integration/api-guard.test.ts` pins the order. **New evidence for argument 1**, from
`RATE-GUESS`'s measurement: one key sustains 350–1,550 upserts/s and degrades on that single row's
lock, so a pre-auth limiter keyed on a shared proxy address would serialise precisely where it is
least affordable.

**`META-OPERATOR-TEXT` — four `meta` fields still publish free text somebody typed.**
Surfaced 2026-09-07 by building the `META_KEYS` registry, which required reading all 65 `recordEvent`
call sites. **Considered and deliberately left open** in the same pass that closed the staff-identity
exposure, so this is a scoped decision rather than an oversight:

- `document_file.uploaded` → `filename`. The operator's original filename, and in practice often a
  customer or deal name (`acme-dpa-signed.pdf`). The same class as `ruleSchema.note`, which *was*
  closed — the difference is that a note has a live home on `access_rule` to be read from, and a
  filename's only home is the audit row.
- `event_endpoint.*` and `api_token.created` → `name`. Unvalidated operator labels.
  `event_endpoint.name` is already kept out of *telemetry* labels on the reasoning that "unvalidated
  free text in a metric label is how an address ends up in a monitoring platform" — the argument is
  stronger, not weaker, for a published and unerasable column.
- `subprocessor.updated` → `dpaUrl`, which in some deployments is a pre-signed link.

**`META-ID-LISTS` — the id-list convention is applied inconsistently.** From the same pass.
`groupIds`, `labelIds` and `requirements` are published as id lists in several places, while the
`update` and `control` editors deliberately strip id sets in favour of counts *because* "the audit log
must not accumulate id lists it cannot query on". Three sites keep them. Either the convention is
right and those sites should follow it, or it is wrong and the two editors are losing information.

**`WITHHOLD-MARKER` — a consumer is not told that a key was withheld.** From 2026-09-07's
withholding work, recorded in the inbound-API spec §12.4. At the *write* the names of dropped keys are
recorded on the event (`metaKeysDropped`); at the *read* nothing distinguishes "this event has no
`errorDescription`" from "it has one you cannot see". Publishing the withheld *names* would be
harmless, but no consumer has asked, and inventing the field before there is a reader is how a
surface grows.

**`CSV-FORMULA` — the audit CSV export does not escape formula-leading characters.** From the
analytics plan, 2026-09-07. A `meta` value beginning with `=`, `+`, `-` or `@` opens as a formula
when the file is opened in Excel — the classic CSV-injection surface. `csvField()` in
`audit/export/+server.ts` is RFC 4180 correct, which is what was asked (quote every field, double an
embedded quote), and RFC 4180 has no opinion on spreadsheet formula prefixes. This file is handed to
auditors, who open it in exactly the tool that treats a leading `=` as a formula.

### Product gaps

**`REQUEST-INDEX` — whether `/request` should be indexable is undecided.** The sibling of
`SUBSCRIBE-INDEX`, which was decided on 2026-09-07 in favour of indexing. `/request` still carries
`noindex, nofollow`, which also suppresses its canonical and hreflang alternates and keeps it out of
the sitemap. It is not token-bearing, so the argument that settled the two `subscribe` siblings does
not reach it either way. A decision for the repository owner.

**`INVITE-BULK` — invitation is single-recipient.** Decided on 2026-09-07: ship one at a time, with
the primitive shaped so bulk is a loop over it (`inviteRequester` is one transaction per invitee, and
its docstring says so). Design §9.4 says "bulk invitation covers the reverse direction", and the
direction is now covered; the batch is not. What bulk adds is where the sharp edges are — partial
failure, per-recipient audit events, and one paste mailing a document set to the wrong company.

**`INVITE-WAIVERS` — an invitation cannot waive an agreement.** From 2026-09-07. The server records
the full proposal as `required`. The reasoning, in the code: an approver waives because they weighed a
request against a paper NDA already on file, and an invitation weighs nothing. Adding the control is a
product decision, not a gap in the implementation.

**`INVITE-COUNT-ZERO` — a group- or tier-scoped invitation that is waiting on an agreement mails
"0 document(s)".** From 2026-09-07. The count comes from `countGrantDocuments`, which counts what a
*live* grant confers, and an inert grant confers nothing yet. It is the same shape
`mail_request_acceptance_required_body` already has, so it is not new — but the invite is a colder
first contact than an approval, and "access to 0 documents" is a poor one. The fix needs a
non-live variant of `grantCoversDocument`.

**`REPORT-ACCEPTANCES` — the access report omits agreement acceptances and grant scope.** From the
analytics plan, 2026-09-07. Design §4 lists both — template, version and SHA-256 for each acceptance;
tiers, groups and term length for each grant's scope — among what the report contains, but
`CompanyDetail` (`src/lib/server/analytics/index.ts`) carries neither, and `reportBody()` says so in
the PDF's own "Scope of this report" section rather than silently under-reporting. Closing it needs its
own query against `nda_acceptance` and the grant-scope join tables, plus its own tests — `companyDetail`
was built to answer requesters, grants and downloads, not acceptances. A completeness gap, honestly
disclosed rather than a silent one, and the disclosure is not a reason to leave it.

**`DASHBOARD-EMPTY-FUNNEL` — the funnel panel renders five labelled zero counters rather than an
empty state.** From the analytics plan, 2026-09-07. Every other dashboard panel
(`admin_dashboard_downloads`, `_demand`, `_companies`) falls back to `EmptyState` when its window
holds nothing; the funnel panel never does, because it always has exactly five rows to show — three
of the five other panels' cards are lists that can be empty, and the funnel is five named cumulative
counters that cannot. Judged correct during review (a list of labelled zeros — Submitted 0, Verified 0,
Approved 0, Denied 0, Granted 0 — is self-explanatory where a blank list is not) and recorded here
only so the choice is visible rather than reading as an oversight.

### Performance, all on hot paths

**`LABELS-FULL-SCAN` — `labelIdsForDomain` reads the whole `domain_label` table.** D2. On the
verification path, deliberately: the wildcard rule lives once in `patternMatches`, and a `LIKE` in SQL
would be a second implementation that drifts — which `TIER-WIDEN`'s closure makes more valuable, not
less, since the engine now has one more property that a second implementation could fail to share.
Bounded by the operator's label list times the domains a CRM has asserted, so it is a scaling
question, not a bug.

**`ACTIVITY-COST` — the cost of the request the rate limit *admits* has never been measured.**
Named by `RATE-GUESS`'s measurement on 2026-09-07, which deliberately stopped at the limiter. At the
default 120 calls/minute, one token may pull up to **60,000 audit rows per minute** through
`/api/v1/activity` at `limit=500`, each page a keyset scan over an append-only table plus a
`touchToken` upsert. The limiter costs 1ms; this is where the surface's real expense lives, and
`tests/bench/ratelimit.bench.ts` is the pattern to follow (`pnpm bench`, deliberately not in CI).

### Test suite

**`AUTH-FLAKE` — `auth.spec.ts:92` fails occasionally under full-suite load, undiagnosed.**
Phase 4 §6.2 disproved the contention hypothesis and ruled out silent retries (`retries` is 0). It did
not reproduce in three full runs or twenty single-worker repeats. The next attempt should capture the
received URL from a real full-suite failure before changing anything. `--repeat-each` is not a valid
stressor for this suite — workers collide on the shared `admin` fixture account. **Note for the next
attempt:** the e2e servers now run `build/index.js` with `ORIGIN` set, and each test gets its own
client address, so the environment this was last chased in no longer exists. Re-establish the failure
before trusting any earlier reasoning about it.

**`AGREEMENTS-SPEC-FLAKE` — `admin-agreements.spec.ts:59` failed once in five full e2e runs.**
Found 2026-09-07. "Publishing is refused while a locale has no body" timed out waiting for
`version-incomplete`, i.e. the publish appears to have succeeded. It passed in isolation and in the
other four full runs. Deliberately not chased on one occurrence — and recorded rather than dismissed,
because a publish that succeeds when a locale is incomplete is a correctness claim, not a UI timing
detail. Reproduce before theorising.

**`TELEMETRY-PROVIDER-TIMEOUT` — `telemetry-provider.test.ts`'s idempotence case timed out once.**
Found 2026-09-07, under a machine running twelve agents, several Testcontainers stacks and an e2e
build at once. It passes 5/5 in isolation and nothing in the working tree touched it or the module it
covers, so a 5-second timeout on an awaited SDK import under that load is the parsimonious
explanation. **A watch item, not a diagnosis** — if it recurs on a quiet machine it is real.

**`EGRESS-FANOUT-FLAKE` — `egress-fanout.test.ts` failed six cases in one shuffled full run.**
Found 2026-09-07 and **not attributed**. It passes alone (10/10), passes paired with the file whose
agent saw it (27/27), and six consecutive shuffled full-suite runs afterwards were green (530/530
each). Recorded as unexplained rather than unreproducible, which is the honest distinction. The file
opens a held transaction on a second connection and gates on it, so a timing cascade inside the file
is the likely shape — and its own `beforeEach` asserts that other files' `audit_event` rows are
harmless to it, which is an assumption worth re-testing before anything else.

**`NDA-TEMPLATES-SWEEP` — the last table-wide sweep in the integration suite.**
`tests/integration/nda-templates.test.ts` still deletes `nda_template_version` and `nda_template`
wholesale in `beforeEach`/`afterAll`, and its fixed slugs (`mutual`, `reseller`) depend on that sweep.
`UNSCOPED-DELETES` scoped the other four files on 2026-09-07 and proved it by counting rows across
sixteen tables afterwards (all zero); this one was left because scoping it means giving every case a
unique slug, and it never failed across twelve shuffled seeds. One instance of a closed class.

**`UPLOAD-REPLACE-E2E` — nothing drives a replacement upload.** From 2026-09-07. `UPLOAD-E2E` turned
out to be already covered, but the version-2 path is not: no test uploads a second file to the same
document and asserts the previous row's `is_current` flips to false. That flag is what decides which
bytes a grant holder receives, so it is worth a browser.

**`TWO-SERVERS` — the e2e run starts two application servers against one database.** Open since
Phase 2. The `origin` project's server exists only to prove canonical URLs come from `BASE_URL`, but
it runs migrations and the full job runner too. Nothing has gone wrong because of it, and it is the
first thing to suspect when something does.

**`ACTOR-ID-UNTESTED` — the erasure test cannot isolate which mechanism removes a purged requester
from a company.** From the analytics plan, 2026-09-07. `purgeRequester` blanks `requester.company_domain`
to `''` and nulls the requester's past `audit_event.actor_id` rows in one transaction, and
`tests/integration/analytics.test.ts`'s erasure case (rightly) calls only that one function — it is
what a real purge does. But that means no test distinguishes the two guarantees spec §4.1 now names
separately: the domain filter, which is what actually excludes the requester from `companyDetail`, and
the `actor_id` nulling, which is independent defence-in-depth that currently does no work the domain
filter is not already doing. Isolating the second guarantee would mean writing a case that nulls
`actor_id` without also blanking `company_domain` — i.e. bypassing `purgeRequester` rather than calling
it, which is exactly the shape of test that invents a state the real code path never produces.

### Environment and tooling

**`S3-VERIFY` — the audit sink's object-lock premises are unverified against real Amazon S3.**
B1, and the oldest item here. **Parked by decision on 2026-09-07**, because it needs credentials this
project does not have; the "not verified against Amazon" wording stays in the design's §16 and
`self-hosting.md` §13 until it is done. Both premises hold against MinIO
(`specs/2026-09-04-audit-sink-spike.md`) and both are what the S3 Object Lock documentation specifies,
which is weaker than having run them. Against a bucket with object lock and a governance default: PUT
an object; **PUT the same key again — it must add a version, not be refused**, because §5.2's
deterministic key and the whole retry path depend on it; `list-object-versions` shows two; attempt a
delete without `s3:BypassGovernanceRetention` (refused) and with it (succeeds). Minutes, once
credentials exist.

**`E2E-DB-LEAK` — throwaway e2e databases accumulate in the dev Postgres.** Found 2026-09-07: eight
`trustcenter_e2e_*` databases left by runs killed before `globalTeardown`. Cosmetic and pre-existing,
but it is unbounded, and the teardown is the only thing that drops them. A sweep of stale ones at
provision time would close it.

**`MAILPIT-PIN` — the Mailpit image tag now lives in two places.** From 2026-09-07's `SMTP-ATTACH`
work, which starts `axllent/mailpit:v1.31.0` in a Testcontainer. `compose.dev.yaml` pins the same tag.
They must move together, and nothing enforces that.

### History and records

**`A-MERGE-LABEL` — closed as won't-fix, 2026-09-07.** `a9c56a3` labels subsystem A's merge as
"subsystem D", so a reader following the decomposition's letters looks for event egress under D and
finds the inbound API. It was rewritable while `main` was unpushed, and the repository owner declined:
correcting one commit message rewrites all 64 commits after it and re-signs every one of them, which
is more churn than the confusion costs. **Correct it in prose if it ever matters** — the decomposition
(`specs/2026-08-31-integrations-decomposition.md` §4) is the authority on which letter is which.

**`UNSIGNED` — eleven commits in the published history are unsigned.** 3d. `59f6bf4` through
`938eb0e`, from 3b's signing stall, on explicit instruction after the second Secretive refusal. They
are on `origin/main`, so correcting them means rewriting published history — a decision, not a chore.

---

## Deferred by design

Not tasks yet. Each is a decision somebody has to take before it becomes one, and each has its
argument in a spec.

- **Subsystem E — SCIM.** Staff provisioning and deprovisioning;
  `specs/2026-08-31-integrations-decomposition.md` §4. The last subsystem in the decomposition and the
  next thing on the roadmap.
- **Phases 5, 6 and 7 of the original design**, decomposed on 2026-09-07 into four deliveries rather
  than three — `specs/2026-08-28-trust-center-design.md` §11. They were never on this list, which was
  an omission: they are the largest open work in the project.
  - **Phase 5b — content operations.** Owners, review intervals, the staleness dashboard, certificate
    expiry warnings. Shares nothing with 5a but a phase number: it adds columns to the content types
    and a job, and reads no audit events. Needs its own design.
  - **Phase 6 — the answer library.** The `answer` table exists from Phase 1 as the FAQ, without the
    per-locale full-text search, tags, owners, review dates or usage counters. It is also what can
    satisfy §11's "most-asked questions" bullet, which 5a relocated here because nothing counts
    question usage until this exists.
  - **Phase 7 — v1.0 hardening**, minus one piece. The WCAG 2.2 AA pass and the security hardening
    review audit *screens*, so they must come after 5 and 6 or every surface those add is audited
    twice. `security.txt` and the disclosure page are independent of that ordering and can land at any
    time. A real `SignatureAdapter` is **not** hardening — it is an outbound integration with an
    inbound webhook, and belongs with the integrations decomposition, with its own design.
- **Per-domain token scoping.** Inbound API spec §13, reconsidered and deferred again during D2's
  planning. §12.2's containment — `RULE_PATTERN` admits no catch-all — and §5.3's label authority
  stand in its place.
- **The company-cohort axis.** Inbound API spec §12.1 is the argument for revisiting it: a label binds
  to whoever controls a domain, not to a company. It fixes subdomain takeover, silent loss on a domain
  change, and two companies sharing a domain.
- **Attribute facts with predicates** (`arr >= 100000`). Inbound API spec §13. A predicate language is
  a large permanent surface and every operator-facing form has to render it.
- **Public-suffix awareness in `RULE_PATTERN`.** Inbound API spec §12.2. `*.co.uk`, `*.vercel.app` and
  `*.github.io` are valid rule *and* fact patterns.
- **Per-request read evidence** — timing and caller IP. Inbound API spec §13; §8.2's ledger is per
  token per day.
- **The syslog adapter buffers a whole batch before writing it.** B2. At the 8 MiB ceiling the framed
  array and its concatenation exist at once. Worth doing only alongside a change to the write path,
  because `ended = true` is set in the single write callback that separates a graceful mid-batch FIN
  from a completed write — and `SYSLOG-RESET`'s closure on 2026-09-07 showed by mutation that this is
  the one flag the whole reason-mapping rests on.

---

## Closed

Kept with the date and the evidence, so the backlog records what was once considered — and so the
next reader does not re-verify what has been verified.

### Closed 2026-09-07

Nineteen items in one pass, across twelve agents. Where an item was closed by *proving* the code
already correct, that is said rather than glossed.

| Item | How it closed |
| --- | --- |
| `META-FREEZE` | `META_KEYS` in `src/lib/server/audit/meta-keys.ts`, 87 action names, enforced in `recordEvent` — the only writer. An undeclared key is dropped, its *name* recorded on the event, and `MetaKeyNotDeclared` thrown outside production. |
| `META-EDITORS` | Closed by exact static equality, both directions, against the nine editors' Zod schemas — resolving `...rest` spreads so it grows with the schema. Twelve keys had been publishing with no key-level approval at all under the old blanket entry. |
| `META-NOTE` | `ruleAuditMeta()` publishes `noteLength`, never the note body. The note still lives on `access_rule`, which is what the audit column is not. |
| `TIER-WIDEN` | A shadowing rule's tier set is now a ceiling. The backlog's partial-order objection was answered, not routed around: the subset lattice has a **meet**, so the ceiling is total. Exhaustive sweeps: 448 → 0 widenings over two-rule universes, 22,070 → 0 over three-rule. `RULE_PATTERN` and `blanketNeedsAHuman` untouched. Design §6.5 rewritten. |
| `NO-STORE-4XX` | Stamped in `hooks.server.ts` on `/api/v1` only; `/api/branding/logo` and both delivery routes deliberately excluded. Spec §2's sentence restored rather than softened again. |
| `FONT-COVERAGE` | Both PDFs. The premise was wrong (see the note above). Unrepresentable runs now render as their code points — `[U+7530 U+4E2D U+592A U+90CE]` — capped at six per run, the watermark line shrunk to fit, the record's escapes wrapped as words. Stored name and template SHA-256 verified untouched. |
| `RATE-GUESS` | `API_RATE_LIMIT_PER_MINUTE`, 1–60,000, default 120 — and measured: one key sustains 350–1,550 upserts/s, peaking at 8 concurrent callers, so 120/min is 0.1–0.6% of a single bucket. 120 survives as a policy on the work an admitted call does, *not* as a limiter-cost bound. Spec §3.6. |
| Staff identities in `meta` | Withheld from `activity:read` **and** event egress, kept in the ledger and the admin audit page. Egress was verified reachable first — the red phase printed a real POST body carrying the email and OIDC sub. A test now fails if the list is applied to the audit sink "for consistency". |
| `PORTAL-VISUAL` | Accent ramp derived from `--tc-primary` in linear-light sRGB, closed-form; 7 named hexes plus a 512-colour sweep of the sRGB cube, 0 contrast violations, ink/accent ≥ 5.8:1 for any operator hex. `portal/Badge` merged into `ui/Badge` (all 20 admin importers checked). Palette guard widened to the portal, floor 55 → 75 files. |
| `SUBSCRIBE-INDEX` | Decided: indexed, canonical and hreflang alternates restored, added to the sitemap. The two token-bearing siblings keep `noindex`. |
| `INVITE` | `/admin/grants/new`. A grant with `request_id` null, a `sign_in` magic link, inert until every recorded agreement is accepted, and a dedicated `invite` mail template in both locales. A deny rule warns and requires confirmation, recorded as `confirmedDenyRuleId` — an id, so a confirmation cannot clear a different rule. `source = 'invite'` stays unreachable, now deliberately. |
| `PAGE-COUNT` | `drizzle/0031`, nullable, taken from the call that already enforced the cap. `assertPdfPages` collapsed into `readPdfPageCount`. |
| `SMTP-ATTACH` | A real Mailpit Testcontainer: byte identity checked against Mailpit's own SHA256 *and* a readback, four mutations proving the assertions sensitive. `MailNotConfigured` pinned for the first time, including that a *different* failure still rethrows. |
| `SYSLOG-RESET` | The implementation already honoured §13 — proved by mutating the `ended` gate and watching the new test fail, not by reading. |
| `OPENSSL` | A preflight naming `openssl` and the `-addext` requirement, a CI step, and a README declaration. No dependency added. |
| `UNSCOPED-DELETES` | Three files scoped, proved by a probe counting rows across sixteen tables afterwards — all zero. Found by running: `nda_template_version.template_id` is `RESTRICT`, not cascade. The dead sweep in `tests/helpers/admin.ts` went too. |
| `MAIL-SPAN-FLAKE` | **Not a missing reset.** A surplus span was a surplus *send*: `expiry.test.ts` leaves a `pending` row whose `next_attempt_at` is past, and the next file's `drainOutbox` claims it. Needed both a file and a test shuffle to show. Twelve seeds green after. |
| `FLOOD-FLAKE` | Root cause measured: under `vite preview` every worker shared one address bucket — the whole suite produced a single `request:ip` row. Each test now mints its own address, which forced the e2e servers onto `build/index.js` (the Dockerfile's own entry), with `ORIGIN` and `BODY_SIZE_LIMIT` following. |
| `BOM-LINT` | `local/no-literal-bom` in `eslint.config.js`, verified firing on a string, a template literal, a comment, a file-leading BOM and Svelte markup. |
| `RETURN-VISIT` | A resume form on `/request`, and a redirect that says why it happened. `requestSignInLink` issues a `sign_in` link to any known address and `null` to any other, writing no row and recording no event for the latter, so there is nothing to observe. The limiter is charged **before** the lookup, so an unknown address costs exactly what a known one does — pinned by a case proved to bite by mutation. The mail goes in the requester's stored locale. |
| `NAV-BADGE` | 60-second per-replica memo behind the existing guards, caching the healthy `null` too. Still zero queries while the sink is off, which is the default. |
| `AUDIT-COUNT` | The unbounded `count(*)` is gone. The panel now reports **how many events sit above the last batched sequence** — exact, an index range scan bounded by the gap rather than by the ledger's age (measured on 2M rows: 9 buffers / 0.13 ms at a gap of 900, against 1,573 buffers / 56.7 ms for the whole-ledger count, which only ever grew). The head stays its own index-only backward scan at 4 buffers. With no batch cut the panel says the whole log is outstanding rather than counting it, so a deployment that never enabled a sink is not handed an alarming figure. `ledgerCount`, its cache and the five tests that pinned it were removed rather than left dead behind a cache; the exact total survives where it belongs, inside the signed attestation. |

**Also closed 2026-09-07, and not previously on the list:**

| Item | How it closed |
| --- | --- |
| `TELEMETRY-METER-ORDER` | `recordingMetrics()` lacked the per-test `beforeEach` reset that `recordingSpans()` had, so the first case in a file passed only because it ran first. Fixed in the helper; seven redundant manual resets removed; eight shuffle seeds green. |
| `VARY-API` | `Vary: Accept-Language` was appended to every unprefixed path — `/sitemap.xml`, `/robots.txt`, `/branding.css` and all of `/api` — on a predicate whose comment had been untrue since the API shipped. Now on the negotiated redirect only, with four cases proved to bite by mutating the predicate back. |
| `ORIGIN` undocumented | `ORIGIN` and `PROTOCOL_HEADER` were documented nowhere and set nowhere, so serving the container over plain HTTP refuses every form POST as a CSRF mismatch while `GET`s keep working. `self-hosting.md` §8. |
| `self-hosting.md` on the API | Its "What the API never returns" section told operators an `activity:read` token **can name staff members** and described a "known gap — the nine content editors". Both became false on 2026-09-07; rewritten. |
| Phase 5a — analytics and the access report | Shipped per `docs/superpowers/plans/2026-09-07-analytics.md` and `specs/2026-09-07-analytics-design.md`: the dashboard (downloads, funnel, demand, companies), the company page, the admin-only PDF access report with §4.1's erasure wording, and the admin-only CSV export. Measured at a 2,000,000-row `audit_event` ledger (spec §7.1): `companies` (~173 ms) and `companyDetail` (~250 ms, almost entirely one full-table scan) exceed the 50 ms threshold §8 names for the deferred rollup. Reported to the repository owner rather than optimised — the rollup decision is theirs, not this task's. Four further gaps this plan surfaced are new items under Open: `REPORT-ACCEPTANCES`, `CSV-FORMULA`, `ACTOR-ID-UNTESTED`, `DASHBOARD-EMPTY-FUNNEL`. |

**Closed earlier, verified on 2026-09-07 as already shipped** — see the reliability note above:
`AGREEMENT-PROBE` (`538aaac`), `GRANT-COUNT` (`2cb288e`), `VERSION-BODY` (`58f7948`), `UPLOAD-E2E`
(`db401cb`, `dacc7e8`), `DEV-PG-PORT` (`compose.dev.yaml` publishes `${POSTGRES_PORT:-5432}`). The
three performance items left a real coverage gap, which is now closed: mutation testing showed **493
integration tests did not notice a document behind an unsigned agreement being handed over.**

### Closed by the 2026-09-06 consolidation

All inherited from the phase 1–3 records and all confirmed shipped by reading the code:

| Item | Where it landed |
| --- | --- |
| `BEFORE TRUNCATE` trigger on `audit_event` | `drizzle/0003`–`0004` |
| `__Host-` prefix on the staff session cookie | `auth/session.ts` |
| A CSP that enforces the no-third-party claim | `vite.config.ts`, `auto` mode |
| An e2e assertion that the portal loads no third-party resources | `tests/e2e/security.spec.ts` |
| CHECK constraints on `staff_user.role` and `audit_event.actor_type` | `drizzle/`, widened in D1 |
| Revoke prior sessions on re-login | `revokeAllStaffSessions` in `auth/callback` |
| Audit failed OIDC callbacks | `staff.login.denied` and siblings |
| A project `handleError` hook | `hooks.server.ts` |
| `noindex` on the admin shell | `x-robots-tag` in the admin layout |
| Session cleanup job and its index | `jobs/index.ts` |
| `seq` typed `.notNull()` | `db/schema/audit.ts` |
| `vitePreprocess()` | `vite.config.ts` |
| Scaffold residue (`src/lib/index.ts` and friends) | removed |
| A distinct action name for translation edits | `translationAction()` |
| Requester retention sweep | `jobs/index.ts` retention sweep |
| `RuleDecision.tiers` computed and never read | closed by P3.18 — `verify.ts` intersects the rule's set with the request's |
| Duplicate-slug creation 500s on Postgres 23505 | `uniqueViolationField` / `duplicateFail` |
| `AdminRequestDetail` carrying both `tiers` and `requestedTiers` | one name now |
| The notification tick's read-then-write race | Phase 4 §6.1, monotonic `last_notified_at < v.cursor` |
| `setting.test.ts` intermittent failure | Phase 4 §6.2, `beforeEach` clean slate |
| `access-portal.spec.ts:149` intermittent failure | Phase 4 §6.3 |
| The `nda-delivery` order-dependent FK failures (three of them) | D2, `2651298` / `c0df8c9` / `93df72b` |
