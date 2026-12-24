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

The follow-up round's own questions and the review of #112 are under *Closed 2026-12-11*.

- **`AUDIT-SENTENCE-CAPITAL` — an audit sentence that opens with a noun opens in lower case.**
  Seen on 2026-12-23 on the request review page's "Earlier activity" panel, in German: "die Anfrage
  von … wurde zur Prüfung vorgelegt". `auditSubjectSentence` (`src/lib/admin/audit-subject.ts`)
  fills `{actor}` or `{subject}` from catalog nouns written for the middle of a sentence ("ein
  Teammitglied", "das System", "the request from …"), so every sentence that opens with one starts
  small, on the audit log, the company page and the review page alike. A sentence that opens with a
  resolved name must keep it as written (an email address is not capitalised), so the fix belongs
  where the sentence is assembled, not in CSS; `tests/unit/audit-subject.test.ts` pins about forty
  sentences in the current form.

- **`GRANT-PAGES-ERASED` — the grants list and a grant's page show an erased person's placeholder
  address.** `purgeRequester` sets the address to `purged-<id>@invalid` and empties the name and
  company. The requests list and the request review page say "Erased requester" instead; the grants
  list (`src/routes/(admin)/admin/grants/+page.svelte`) and the grant page's header print the
  placeholder. Read from the code on 2026-12-23, not seen on screen: the dev data has no erased
  requester.

- **`INVITE-SPEC-SHARED-TIER` — `admin-invite.spec.ts:167` fails beside specs that seed agreements.**
  "the first click after typing the last address counts" invites three addresses to the whole
  `request` tier and expects all three invited. Run with `admin-requests`, `nda-journey`,
  `admin-early-typing`, `admin-primitives`, `admin-grants`, `admin-overview`, `admin-narrow`,
  `admin-access` and `access-journey` (`--project=app --no-deps`) it failed three times of three on
  2026-12-23, once of them on an unchanged `main` (2fb14c86): every address refused with "One of
  the agreements has no version that can be shown in every language". Alone the file passes. A
  whole-tier invitation takes in every published document of the tier, so it meets whatever
  agreement another file's fixture document or group carries at that moment; which file was not
  traced. What to do: invite to a document the test seeds itself.

- **`E2E-LOAD-TIMEOUTS` — a full local e2e run times out while another worktree runs one.** On
  2026-12-23 a full `pnpm test:e2e` on `main` ended 910 passed, 9 failed, 8 not run, every failure a
  30-second test timeout, while a second worktree ran its own suite on the same machine and dev
  Postgres (load average 13 on 12 cores). Eight of the nine files passed when rerun together;
  `admin-subprocessors.spec.ts:81` ("one save writes the details, the location and both
  languages") timed out again in that rerun and passed three times alone, in 7 to 11 seconds. It is
  the slowest of them: a sign-in, two page loads and eleven fills. Not shown to fail on a quiet
  machine. What to decide: a longer timeout for the long editor cases, or fewer workers when the
  machine is shared.
  The same day, with the load average near 56, one run never got its first server: Playwright gave
  up after the 300 seconds `webServer.timeout` allows, with the build's output printed and no
  `Listening` line. Seen once; the three full runs after it passed.

- **`UNIT-LOAD-TIMEOUTS` — a full `pnpm test:unit` times out under the same load.** On 2026-12-23,
  with the load average between 12 and 18, three full runs each ended with 4 to 9 failures, all
  timeouts: the 5-second default in `hooks-cors`, `hooks-form-limit`, `hooks-staff` and `sitemap`,
  and the 20-second limits in `mail-not-configured` and `upload-inflation`. The six files pass
  together when run alone on the loaded machine, and the whole suite passes on a quiet one. Each of
  the hook files imports the whole server hook, so its first case pays for that import. What to
  decide: a longer limit for the cases that import the hook, or fewer workers when the machine is
  shared.

- **`AGENT-CLIENT-SECRET` — Gemini and Microsoft Copilot cannot connect.** The authorization server
  knows an agent only by its Client ID Metadata Document, as a public client. Gemini Enterprise's
  custom MCP connector takes a client ID and a client secret an administrator pastes in, and says
  secretless PKCE clients are not supported; Copilot Studio's MCP wizard offers dynamic client
  registration or a pasted client ID and secret (read from the vendors' documentation on
  2026-12-23, not tried against a deployment). The Agents page's setup banner
  (`AgentSetup.svelte`) therefore gives both a card that says they cannot connect. What would open
  both: a client an admin registers on the console, with a secret shown once and the redirect
  address the vendor names, accepted at `/auth/oauth/token` for `<BASE_URL>/mcp`. That is a second
  kind of client next to the metadata document, so it needs its own decision. Tracked in #201.

- **`DEADLINE-READS-TODAY` — a passed deadline is judged by today's agreements, not by those of the
  day it passed.** `waitingVerdict` (`src/lib/server/nda/waiting.ts`) compares each acceptance with
  the deadline, but reads the mapping, the version in force and the acceptance scope as they are when
  it runs, at most one `grants:remind` run (6 hours) after the deadline. If an operator publishes a
  new version, moves a group to another agreement or narrows the scope in between, a grant accepted
  in time is closed; if they take the agreement away, one never accepted starts. Decided 2026-12-22:
  none of the three keeps a history to read. What to do, if it ever matters: record the verdict's
  inputs when the deadline passes, or activate at acceptance for everybody a colleague's acceptance
  covers.

- **`GRANT-WAIVE` — an agreement can be waived when a request is decided, and never afterwards.** The
  waiver is a choice on the decision (`src/lib/server/access/decide.ts`); a live grant that owes
  an agreement has no action to waive it, so the way out is to revoke the grant and decide a new
  request.

- **`DOCUMENT-THUMBNAIL` — an uploaded file is shown by its original name only.** Reported by the
  owner on 2026-12-23, trying the document editor on a phone. Nothing renders a PDF page today.
  What to do: render the first page when a file is uploaded, store the image beside the file
  under a generated key, and serve it through a mediated route on the file's own terms; a file
  that cannot be rendered keeps the name. Decide first whether a gated file's thumbnail is shown
  to staff only.

- **`HINTS-TRIM` — the muted hints beside inputs and controls sprawl.** Reported by the owner on
  2026-12-23, across the console. A copy pass in both catalogs: one short sentence per hint, and
  none where the label already says it. `CONSOLE-GUIDED-FLOWS` under *Deferred by design* names
  the settings hints as part of what the console redesign left.

- **`CHARTS-SPARKLINES` — lists that show a count show no trend.** The rest of what the owner asked
  for on 2026-12-23, after the charts on the overview, insights and the audit log: a sparkline
  beside a count in a list (downloads per document, requests per company). It needs a series per
  row, which no list query has; `activity()` in `src/lib/server/analytics/index.ts` is the shape.
- **`AUDIT-ACTION-TIME-INDEX` — no index serves an audit query by action and time.** `audit_event`
  has `(at)` and `(action, seq)`. The daily download counts (`activity()`, on every load of the
  overview), `downloads()`, `headline()` and the audit chart under an action filter read every
  event of the window and test the action row by row. An `(action, at)` index makes them range
  scans. Insights also counts the period’s downloads three times (`downloads()`, `activity()`
  and `headline()` once each); the series could carry the totals.
- **`GRANT-TIME-INDEX` — no index serves the grants chart.** `grantFlow()` reads `access_grant` by
  the start of its access (`expires_at` less the term), and by `coalesce(revoked_at, expires_at)`
  for the grants that ended; both are sequential scans (`tests/integration/insights-plan.test.ts`
  leaves them out of its scan assertion). The table has a row per approval, so it is small where
  `audit_event` is not.
- **`INSIGHTS-LATER` — figures the Insights page does not have.** How long open requests have
  waited, outcomes by rule and by person, grants about to expire, agreement acceptances, portal
  searches with no result, and a weekly digest by mail. Each would be an `insights.*` operation.
- **`AUDIT-DRILL-COMPANY` — a download mark does not open the audit log under a company or label
  filter.** The log holds a requester only as `actor_id`, and has no filter by company; the marks
  of the download charts are then not buttons.
- **`HOOK-TESTS-LOAD` — six hook unit tests failed once in a full run and passed alone and in the
  next full run.** Seen 2026-12-23 on a machine at load 13 with a build running beside the suite:
  `hooks-cors` (both preflights), `hooks-form-limit` (both 413 cases), `hooks-staff` (the approver
  on `/de/admin/requesters`, GET and POST). The failure text was not captured.

---

## Deferred by design

Not tasks yet. Each waits on a decision, a design or something outside the project, and says which.
The specs they cite are not in the repository; the entry is the record.

- **`PORTAL-COPY-OVERRIDES` — the operator cannot change the portal's copy beyond the home title
  and lead.** The 2026-12-13 copy overhaul (`specs/2026-12-13-portal-copy-overhaul-design.md`)
  ships better defaults, but every other string is still the product's, the same for every
  operator. The owner's direction: let the operator override the templates, edit copy in the
  console, or use the Trust Center as a headless CMS. Waits on a design: per-string overrides
  versus page-level content, how overrides survive a product string being renamed or removed, and
  whether an agent may change visitor-facing copy without confirmation (it changes what a visitor
  sees, so by the operations rule it waits for the person).

- **`DOCUMENT-DIFF` — nothing shows what changed between two versions.** The owner's idea,
  2026-12-23: a diff as git draws one, for two versions of an agreement and for documents in
  general. An agreement version's text is Markdown, so two versions compare as text. An uploaded
  PDF has to have its text extracted first and compares far less cleanly. Waits on a design:
  whether the first delivery is agreement versions only, and where the comparison is reached from.

- **`PORTAL-CHAT` — a visitor cannot ask the portal a question.** The owner's idea, 2026-12-23: a
  chat agent on the portal that answers from the answer library, planned with the first LLM
  connection. Waits on a design. It would be the portal's first request to a model provider, on
  pages that today make no external request and set no cookie; it must answer from what the
  visitor may read (`publicAnswer()` and the tiers), never from a gated answer; and it needs a
  limit on what one visitor can spend.

- **`DASHBOARD-EMPTY-FUNNEL` — the funnel panel shows five labelled zeros rather than an empty
  state.** Judged correct in the analytics review (a list of labelled zeros — Submitted 0 … Granted 0
  — explains itself where a blank list does not) and confirmed by the owner on 2026-12-09. Moved here
  from Open so the choice reads as one.

- **`ANSWER-SEARCH-SCAN` — library search scores every answer on every call.** `searchLibrary`
  evaluates the framework, exact, variant and full-text matches per answer row, with no index to
  narrow it first. Deliberate: a library is hundreds of answers, not millions, and one statement
  keeps the ranking in one place. It waits for a library where a call is measurably slow.

- **`ANSWER-EXACT-COLLATION` — a non-ASCII canonical question can lose its exact match.** Search
  normalises the canonical question in SQL, and `lower()` folds only ASCII when the database's
  collation is C, so `ÜBERMITTLUNG` stays upper case where `normalizeQuestion` folds it, and the
  answer is found by its words instead of ranked as an exact match. Variants are stored normalised
  and are not affected. It waits because the text match still finds the answer, only lower. What to
  do: store a normalised question on `answer_translation`, written by the same `normalizeQuestion`,
  and compare on it.

- **`M2-ANSWER-NOTES` — two things M2 (inquiries) must settle before it sends anything.**
  - The questionnaire export must pass imported text through `src/lib/server/csv.ts`'s formula
    guard: an import keeps `=HYPERLINK(…)` verbatim by design, so the export is where it is defused.
  - `buyer_agent` outcomes must never add or delete variants: search ignores them today, and a
    buyer's agent shaping what the library matches would be a way in from outside.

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
  - **The rest of the console on operations.** The operations spec's later phases: access requests
    and decisions, agreements, grants, groups, rules, labels, settings, branding, tokens, audit log
    reads, requesters and companies, with confirmation for access decisions, grant changes, waivers
    and erasure. Phases 1a to 1c and phase 2 moved the ten content families. Never on this list until
    2026-12-11, the omission the paragraph above already describes once.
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

- **Moved here from Open on 2026-12-10, each with the reason it waits.** The full entries, with their
  measurements and arguments, are in this file's git history before the clear-out.
  - **`RATE-PREAUTH` — an unauthenticated `/api/v2` caller consumes no rate-limit slot.** Deliberate:
    a bad credential costs one indexed lookup and a plain SHA-256, so a pre-auth limiter would add a
    write to bound a read of the same order; and keyed on the address it would put every integration
    behind a proxy without `ADDRESS_HEADER` into one bucket. `RATE-GUESS` measured a single key's
    upsert at 350–1,550/s. A proxy or WAF concern first.
  - **`WITHHOLD-MARKER` — a consumer is not told a key was withheld.** Inbound API spec §12.4. The
    names are recorded at write (`metaKeysDropped`); no consumer has asked to read them, and a field
    without a reader is how a surface grows.
  - **`ACTOR-ID-UNTESTED` — the erasure test cannot isolate the `actor_id` nulling.** Isolating it
    would mean a test that bypasses `purgeRequester` and invents a state the real path never produces.
    The domain filter is what excludes a purged requester; the nulling stays as defence in depth.
  - **`S3-VERIFY` — the audit sink's object-lock premises against real Amazon S3.** Needs AWS
    credentials this project does not have. Both premises hold against MinIO and are what the S3
    documentation specifies; the recipe is minutes once credentials exist (PUT, PUT the same key
    again and expect a second version, then a governance delete without and with the bypass right).
  - **`AGENT-DCR` — clients that need dynamic client registration.** Ruled out by the operations
    spec: only Client ID Metadata Documents identify a client. Revisit if a client the owner wants
    needs RFC 7591.
  - **`AGENT-ELICITATION` — confirming an agent's request inside its client.** MCP is served
    statelessly, with no session to route an elicitation answer back to. Needs session state that
    survives across replicas and a decision between sticky sessions and a shared store.
  - **`INVITE-WAIVERS` — "agreement already on file".** A record of a company's paper agreement and
    a rule for when it satisfies a requirement. It changes how access is decided, so it needs its own
    spec (portal design spec §1, §13).
  - **`CONSOLE-GUIDED-FLOWS` — what the console redesign left of it.** The admin forms are reworked:
    one editor per type with a rail that says what visitors see, sectioned lists, and posture
    statements among them. Left: over-long settings hints, a short note per typeface input on what a
    visitor sees, and whether the console adopts the product typeface, which is the owner's to decide.
  - **`REDESIGN-DEFERRED-SURFACES` — global search, the notification bell, staff last-sign-in,
    requester withdrawal.** Four phases, none with a data model; an inert search box would be a
    promise the console does not keep.
  - **`REDESIGN-STRUCTURAL-GAPS` — four readings a figure draws that the console has no mechanism
    for.** A1's header actions and its per-sink status rows, A3's nearest-rule annotation, A6's
    editable visibility rail. Each is a design decision first. The findings
    document this entry used to point at is not in the repository; the four readings are spelled out
    in this file's history before the clear-out.
  - **`TYPE-DESCRIPTION-WEIGHT` — A10's 300 weight for descriptions.** Applies only once a phase moves
    the console's descriptions from `text-sm` to `text-base`; that phase applies it at those call
    sites.

---

## Closed

Kept with the date and the evidence, so the backlog records what was once considered — and so the
next reader does not re-verify what has been verified.

### Closed 2026-12-23

- **`TRANSLATION-REMOVE` — no surface removed a translation on purpose.** Emptying one is still
  refused; removing one is now a call of its own. Each of the eleven content types has
  `<type>.delete_translation` (id, version, locale), from one definition
  (`deleteTranslationOperation`), over MCP and as `DELETE …/{id}/translations/{locale}`, and a draft
  agreement version's text goes with `agreements.delete_body`. On a published row, an agreement
  with a published version, or a category holding something published, an agent's call waits for
  the person and an API client needs `content:publish`. The default-locale name of a document
  category or an FAQ category is refused, as every other write of it requires one. The console has a button on each language
  tab that holds a text, behind a question, document groups included (no operation; a function
  of their own). The audit verb is `translation_removed`. `tests/integration/translation-removal.test.ts`
  runs every type through the console, an agent, an API client and a confirmation; forcing the
  mode to `allowed` fails it.

- **`TOUCH-DRAG` — a list could be reordered by touch only after a long press, which also
  selected text.** Reported by the owner from a phone. The lists drag through the browser's own
  drag and drop, which a touch screen starts only after a hold. `OrderedTable` now starts a touch
  or pen drag from the handle at once, through pointer events, onto the same drop targets as the
  mouse, the other table of a `dragGroup` included; the handle takes no selection and no scroll.
  `admin-controls.spec.ts` drives it with real touch input. Not yet tried on a device.
- **`CHARTS`**: the overview and insights draw requests and downloads per day, insights draws the
  request funnel as bars, and the audit log draws what its filter matches over time, where a bar
  narrows the log to its bucket. LayerChart, under the unchanged CSP.

### Closed 2026-12-22

**`DOCUMENT-DATE-ON-REGROUP` — a document's groups no longer date it on the portal.**
`document.content_changed_at` (migration `0065`) is the date the home page, the access page and
"last updated" show. Texts, files, category, address, tier and status move it; group membership
moves only `updated_at`, the version an open editor saves against.

**`AGREEMENT-TEXT-LOCK` — a version's text is fixed once it is published, not only once accepted.**
Decided by the owner. `agreements.set_body` refuses a published version for the console, agents and
API clients alike (`precondition`, `body`, `published`), so nothing about a text waits for a person
any more, and `setVersionBody` refuses it under the version's row lock. A correction is a new
version, which everybody accepts again; the publish question and the agent's request say so. This
replaces what "Operations phase 2" below says about the text of a published, unaccepted version.

**`DESIGN-PASS-LEFTOVERS` — the six things the visual pass left to decide.** Decided with the owner:
- **Sign-in page.** The steps of an access request stand beside the request form, below the sign-in.
- **A held-back document** still says "Not available right now". A note under the list now says what
  that means, that nothing is asked of the reader, and whom to write to when a contact address is
  set. It does not say why: that is the operator's own affair.
- **An unmatched address** keeps the portal's navigation and languages: the root layout loads what
  the header is drawn from (`portalShell`) when `route.id` is null. An unknown address under
  `/admin` keeps the bare page, signed in or out.
- **The request form** puts "Everything" first, then the documents as compact rows under their
  category's name, each summary cut to a line. Nothing is folded away.
- **An agent's pending change** is described in every compiled language. `describe` takes the
  locale, `sentences` (`ops/sentences.ts`) renders each one when the request is stored, and
  `pending_action.descriptions` (migration 0064) holds all but English. Stored as sentences rather
  than message keys: a key would name nothing once an upgrade renamed the message. A request from
  before the migration reads in English, and so does everything an agent sees.
- **Console lists** stack each row below 640 px (`STACKED` in `admin/table.ts`), in both shared
  tables. The header row goes with it, so a list on a phone has no sorting; the columns a list hides
  on narrow screens stay hidden.

**`REFUSED-NON-SECTION` — a refused company page or access report is named.** `refuseRole` sends the
route id without its parameters, and the refusal page looks it up in `REFUSED_PAGES`
(`admin/refusal.ts`) as well as in `ADMIN_SECTIONS`. Only a key of either is ever worded.

**`DOCUMENT-DELETE-CASCADE-RACE` — the deadlock is reproduced and gone.** `lockDocumentForDelete`
reads the links again under the document's lock and starts over, from a savepoint, when one is new.
`posture-lock-order.test.ts` holds it: without the second read it fails with 40P01.

**`AGREEMENT-OWED-VS-GATE` — what a grant owes now follows the current mapping, everywhere.**
Decided with the owner: "the current mapping wins". `owedAgreements` (`access/grants.ts`) gives
what each grant owes now: every agreement its covered documents currently require (`proposeFrom`
over their groups and the current default), less the agreements waived on that grant. It shares
`currentRequirements` with the download gate (`narrowByAgreements`), so both run the one
derivation.
- Readers changed: `outstandingAgreements`, `agreementOwed`, `blockedGrants` and
  `activateGrants`. An inert grant now activates on accepting the agreement its documents require
  today. `/access` also runs activation, for a grant whose documents stopped asking for anything.
- The `required` rows in `access_grant_nda` stay as the record of the decision; nothing reads them
  to decide any more. The console's grant page heads them "Agreements when it was decided".
- `waived` rows still decide: a waiver holds wherever the mapping asks for the agreement it
  waived. A newly required agreement only narrows access, as the gate's comment requires.
- Tests: `agreement-owed-live.test.ts` covers a group moved to another agreement after the
  decision (the list, the accept check, activation, the blocked badge and the gate agree) and a
  waiver under both mappings. Fixtures that recorded a requirement with no document behind it now
  put one behind it (`gateGrantBehind`).
- A grant that can deliver nothing right now (its documents unpublished, or at the NDA tier with no
  default agreement) owes nothing either, and is told apart: its term does not start, and
  `grants:remind` sends no mail about it, does not close it and moves its deadline on
  (`postponeUnaskedDeadlines`). The job also starts the grants that stopped owing anything. Each
  start is an `access_grant.activated` event, and one the job makes is mailed. A published document
  without a file still asks for its agreement, but starts no term.
- An agreement with no version in force is asked of nobody: no to-do, no link, no reminder. The
  documents behind it show as not available right now, and the console says "Blocked".
- A passed deadline is judged by when each agreement was accepted (`waitingVerdict` in
  `nda/waiting.ts`): accepted in time, the grant starts whenever that is noticed; an agreement that
  could be accepted and was not, in time, closes it; otherwise the deadline moves on.

### Closed 2026-12-21

**`NO-ROLE-NEW-SUBJECT` — a refusal under a new IdP subject closes the address's row.** When no row
has the subject, the `no_role` refusal ends the sessions and agents of the one row an assertion
exchange would find for the address, on the exchange's terms (`exchangeAddress`, exactly one row,
the grant offered), and never for an address the IdP marks as unverified. Test:
`auth-callback-agents.test.ts` (under a new subject, and the cases that close nothing).

### Closed 2026-12-20

**`ONE-API` — one API, and one place for sign-in (issue #163).** `/api/v1` is gone. Activity and
facts answer under `/api/v2` for API clients with `activity:read` or `facts:write`, whatever
`API_ENABLED` says, and an API client may hold a static secret for a caller that can only send a
fixed header. Migrations `0054` and `0055` turn each API token into a client with the same id, so
facts and old audit events still name it, and carry no secret over. SCIM answers at `/auth/scim`
with a switch, a secret and an audit actor of its own; staff sign-in moved to `/auth/sso` and the
authorization server to `/auth/oauth`. Tests: `api-token-migration.test.ts`,
`api-client-endpoints.test.ts`, `scim-secret.test.ts`, and the e2e specs on the new paths.

**`AGENT-BLOCK-CONSENT` — an ending the person may not overrule now holds against consent too.**
Decided with the owner: a revocation by an admin, by SCIM or by a refused sign-in is, by
`mayReallow`, not the person's to lift, and the consent page let them lift it anyway by connecting
the same client again. `blocksConnection` now covers consent grants revoked by somebody other than
the person, naming the exceptions (the agent's own, the person's own, `code_reused` and
`refresh_reused`) so a reason added later blocks by default. It is still the one rule the
exchange, the Agents page and now the consent page read: the page says so in place of **Allow**,
`approveAuthorization` refuses under the person's lock (`ConnectionBlocked`), and **Allow again**
lifts only a row that blocks. A person's own revocation of an auto-connected grant therefore also
blocks their consent for that client, which they may lift themselves. Tests: `oauth-tokens.test.ts`
(after a revocation) and `oauth-consent.spec.ts` over HTTP; `self-hosting.md` §Agents describes it.

**`ANALYTICS-TOP-FLAKE` — already fixed when it was filed.** #113 rewrote the assertion 22 seconds
after #115 recorded the entry: the test no longer looks for its own document in `top`, but asserts
count deltas and that `top` is ordered. Integration files run one at a time
(`fileParallelism: false`), so no other file can move the deltas mid-test. Probed, not only read:
two full shuffled integration runs on 2026-12-19 and 2026-12-20 (seeds 4242, 777) passed.

### Closed 2026-12-19

**`LOGIN-SCIM-LOCK-ORDER` — a sign-in and a SCIM update no longer deadlock.** `reconcileLogin`
took the person (`NO KEY UPDATE`) and then the SCIM record (`FOR UPDATE`), while a SCIM update
takes its record and then, in `enforce`, the person. It now locks every record it may change, the
one its sign-in name matches and any old one still linked to the person, in id order before it
touches the staff row. `tests/integration/scim-login-lock-order.test.ts` pauses a second
connection between those two locks, for the matched record and for the old one; before the fix,
both cases failed with `40P01 deadlock detected`.

### Closed 2026-12-14

**S1a — the JSON API is a REST API, behind a switch of its own.** `POST /api/v2/<operation>`
(`OPS-PHASE-1C` below) is gone: a path and a method name the operation
(`src/lib/server/rest/bindings.ts`), an update is `PUT` with the version in `If-Match` (412 when
stale, 428 when missing), a refusal is an RFC 9457 problem document, a change that waits answers
202 with a `Location` to `GET`, and an upload is `multipart/form-data`. `API_ENABLED` governs
`/api/v2` and `MCP_ENABLED` only `/mcp`; the OAuth surface answers while either is on.
`api-only.spec.ts` and `mcp-only.spec.ts` prove each switch over HTTP against a server that has
only that one on. `self-hosting.md` §16 describes the API.

**S1b — service principals.** An integration with no person behind it registers on the console's
API clients page, holds up to two credentials (a `tcs_` secret or a pasted public JWK) and trades
them at `/oauth/token` (`client_credentials`, `private_key_jwt`) for a 15-minute `tct_` token that
`/api/v2` accepts, within the scopes the page granted; it never produces a pending action.
`tests/e2e/service-principal.spec.ts` drives it over HTTP; `self-hosting.md` §16 describes it.
Two owner decisions: principal tokens live in a table of their own, `service_principal_token`
(`oauth_token` and its queries are untouched), and a `rejected_match` outcome removes only `agent`
variants, so a principal's `service` variants stay. Builder's calls: the credential id is the audit
column `actor_credential_id`, the sibling of `actor_grant_id`, not a `meta` key (so no handler can
forget it), which makes the audit sink's format version 3; S1b's catalogue is only `content:read`,
`content:write` and `content:publish`, S2 and S3 add theirs with their operations; there is no
JWKS-URL credential, only a pasted JWK (a URL can be a nullable column later); a principal's
outcomes count in the library's rejection and acceptance queries (`source IN ('staff', 'agent',
'service')`). Accepted: assertion attempts throttle only per address, secret attempts per client and
address, so a secret client can be locked out by someone who knows its id, and keys are the
recommendation for that reason; the address throttle counts an IPv6 address by its /64. Added in
the final review: a principal is issued at most 60 tokens an hour (`sp-issue:principal`, checked
after client authentication and before the insert; past it `/oauth/token` answers 429 with
`Retry-After` and writes neither a token nor an event), because every issuance is a row and an
audit event. `runOperation` refuses a principal holding neither the operation's scope nor its strong
scope before the transaction opens, so `current` (a row lock that answers `not_found`, `conflict` or
a mode's `invalid`) never runs for it and cannot tell it which ids exist. Decided: a later `service`
variant does not lift an earlier `rejected_match` (the library's `sv.source = 'staff'` clause; only
a person's phrasing says the match is wanted after all), while a later `service` `accepted` or
`edited` outcome does, as a staff or agent one does.

### Closed 2026-12-13

**`POSTURE-LINK-CERTIFICATIONS` — decided: no link, because certifications and posture share a
panel.** `StandPanel` draws the certification rows directly above the posture rows in one card on
the home page, so a section link from a posture statement would point at the row above it. The
real problem was the same claim shown twice: the imported `iso-27001` posture statement repeated
the ISO/IEC 27001:2022 certification row, which already says it with a validity pill. That
statement is withdrawn instead (a pending action for the person to confirm), and
`PORTAL_SECTION_KEYS` stays as it is. Revisit only if certifications ever leave the home page.

**`AUDITSINK-STATUS-FLAKE` — the backlog cases read every other file's events as never batched.**
Not a leftover row but a seed that said less than the cases assumed. `seedCursorAtHorizon` moves
the cursor to the head and records no batch boundary (`max_seq` 0), which the coverage cases need.
The backlog's unqueued check reads `max(max_seq)`, though, so after that seed every event in the
shared database counted as never batched, and the oldest of them decided the badge. Whenever the
suite's first event was older than the six-hour threshold (`analytics` and `audit-query` write
dated events), the "nothing waiting" cases failed. Reproduced deterministically with a scratch file
that wrote one two-day-old event before `auditsink-status.test.ts` (`expected { oldestAt: … } to be
null`). The backlog cases now seed with `{ batched: true }`, which records the head as the
boundary; the repro order and four shuffled seeds of every `auditsink-*` file pass.

**`PORTAL-NAME-FALLBACK` — checked: a name in neither the reader's nor the default locale.** Only
the FAQ falls back to a name in any locale, for its category headings (723a8236), because FAQ
section presence counts a public answer by its own translation and never reads its category's
name. Everywhere else the page, section presence and search read the same two locales, so a
control, a control group, a document, a document category or a control's evidence title with no
translation in either is left out of all three alike, which is the intended model rather than a
gap: presence (`presence.ts`) requires the control's and its group's translations, and the
document's and its category's, in the reader's or the default locale; `listPublicControlGroups`,
`listDocumentsByTier` and search's `translationOf` pick from those two. That includes a public
document cited as a control's evidence: one titled only in another locale is left off that
control's evidence list (`listPublicControlGroups` picks the title with `pickTranslation`) for the
same reader it is left off the documents page for. The page also needs its category's name, which
always resolves because a document category must have one in the default locale, so the list
never links a document the page does not show. Control groups, unlike FAQ and document
categories, need no name in the default locale, and keep it that way: a group named only in
another locale is hidden with its controls from the default locale's readers on the page, in
presence and in search alike (search's control query requires the group's translation too), and
`control_groups.create`'s summary says a locale with an empty name is skipped. Requiring one
would be a new refusal for agents and the console, so it waits on someone wanting it. Widening any of them to
"any locale" alone would list content in a section the navigation hides. Raised by the review of
the answer-library follow-ups (#120-#129); a portal fallback for controls was written and dropped
for that reason.

### Closed 2026-12-12

**`FAQ-CATEGORY-LOCALE` — an FAQ category was one string, shown in every locale.** Categories are a
table with a name per locale, like document categories (2786ede4, migration `0049_answer_library`,
which turned each distinct `answer.category` string into a category). The FAQ page shows the
reader's locale, falls back to the default and says so on the heading.

### Closed 2026-12-11

**Operations phase 2.** Updates and agreements are on the operations layer, so an agent can post
an update and draft an agreement through MCP and `/api/v2`; the console's forms run the same
operations.

- **Updates.** A draft, its slug, kind and subprocessor links and its translations are an agent's
  to change. Setting, moving or clearing the publication date, changing the kind of a dated update
  and deleting a dated one wait for the person, each as the only change in its call.
- **Agreements.** An agent creates agreements and versions and writes their text freely. The text
  of a published, unaccepted version and publishing or retiring a version wait; the last two only
  when they would change something. A text outside the agreement subset is refused before it is
  queued; importing from a file stays in the console.
- **A stale version is a conflict.** An agent that sends an out-of-date `expectedUpdatedAt` on a
  change that waits gets `conflict`, not a queued request, and re-reads before asking again.

**`REVOKE-STAFF-GRANTS-LOCK` — `revokeStaffGrants` read the live grants without a lock.** It now
locks the person's row first, in its own transaction or the caller's, so no caller can miss a grant
created concurrently. A sign-in refused for want of a role or as deactivated calls it inside one
transaction that locks the person and clears `last_login_at`, so Claude cannot reconnect through
the sign-in window either.

**`AGENT-ID-JAG` — enterprise-managed agent authorization.** No longer waited on Entra: Claude
issues the assertion itself (auto-connect). The token endpoint takes the `jwt-bearer` grant from
the issuers in `AGENT_TRUSTED_ISSUERS`, finds the person by email, and a revoked auto-connected
grant blocks until "Allow again" (`self-hosting.md` §16).

**The review of #99–#109.** Ten reviews of the series, then the fixes, each on the branch of the
pull request that introduced the defect, each with a test seen failing first. The decisions the
fixes could not take are under *Open*.

- **A console write with no staff session ran.** A form action runs before any load, so the
  layout's redirect guarded only pages that are read: an anonymous POST to `/admin/rules/new` created
  the rule and failed afterwards, with no event. On `main` since before 0.3.0. The hook refuses any
  non-GET request to a console route without a session, by the matched route (#111).
- **`MCP_ENABLED=false` did not turn the agent surface off.** The gate read the path as written and
  the router decodes it first, so `/%6Dcp` reached `/mcp`. The gate reads the matched route too.
- **No client could reach the token endpoint.** The framework refuses a form POST without the app's
  own Origin, which a client in a terminal never sends. Its check is off and `handle` applies the same
  rule to every route but `/oauth/token` and `/oauth/revoke`.
- **OAuth.** The consent page resolves no client for a caller with no session. A client's host is
  resolved without libuv's thread pool. A refused sign-in no longer extends the agent's sign-in
  window, and one refused as deactivated revokes the person's grants. Each message of an MCP batch
  counts against the limit. A code exchange, a refresh, their refusals and a consent denial are audit
  events. `/oauth/revoke` answers 503 for a fault. A client document that cannot be reached is
  refused with one sentence whatever the cause. Spending a code or a refresh token and issuing its
  tokens is one transaction, as revoking a grant is. Clients nobody connected are swept. A consent
  form submitted again after its code lapsed is a new grant with its event.
- **Operations.** A status that shows or hides a published control waits for its person, as does
  moving a published posture statement once more than six are published. A pending delete and a
  pending upload carry the version their description was read from. Adding or deleting a file moves
  its document's version, so a pending publish goes stale. An upload is checked before it can wait,
  and an agent holds at most 50 undecided requests. A fault inside a tool call tells the agent
  nothing about the database. A pending action on a revoked grant cannot be decided. Setting a
  document to the status it already has writes nothing.
- **The JSON API.** An answer the framework writes under `/api/v2` is `no-store`; the token endpoint
  refuses two resources; the OpenAPI document is built once.
- **Migrations.** #104 and #106 both added a 0042. The order is 0042 (`oauth_token.reissued_at`,
  `parent_id`), 0043 (the activity ids), 0044 (`access_request.question_asked_at`), each snapshot
  following the last. A database that ran either branch's old 0042 has to be reset.
- **A textarea's value set in the browser gained a blank first line**, found by the question form
  handing its text back.
- **`CLAUDE-MD-AGENTS`: `CLAUDE.md` now describes the operations layer, OAuth and MCP**: the
  layout, the full jobs list, the three properties of the agent surface that are easy to undo, and
  three lessons from the series. The delivery section now lists every route out of storage, and the
  gated tiers as a membership test rather than one tier by equality.

**The decisions.** The owner answered every entry the review had left open, and the follow-up round
implemented them, each with a test seen failing first unless noted.

- **`AGENT-GRANT-LIFETIME`**: a SCIM deactivation and a sign-in refused for want of a role revoke the
  person's agent grants, and a reactivation revives none. A grant records the role its consent page
  showed (`oauth_grant.consented_role`, 0045) and an agent acts with the lower of that and the
  person's current role, everywhere a role is read; the Agents page shows it.
- **`AGENT-BAD-BEARER`**: a refused bearer this server issued is recorded as
  `oauth_grant.access_token_refused`, at most five per grant per hour; a string it never issued
  records nothing.
- **`AGENT-ACTOR`**: the vocabulary stays person-via-grant; the audit viewer's sentences read "the
  agent of {person} ({host})" for what a client did.
- **`AGENT-CORS`**: the bearer-only agent surface answers CORS for any origin, without credentials,
  from one policy keyed on the route id (`http/cors.ts`); console, portal, `/oauth/authorize` and the
  consent page get none, and with agents off the gate's 404 carries none.
- **`AGENT-CONSENT-HOST`**: the consent page follows Sentry's: the client's declared name (cleaned of
  control and bidi characters) and homepage (https only), then the destination host in bold and the
  full redirect URL beneath.
- **`OPS-STORED-OBJECT-COMMIT`**: an object is deleted only after the transaction that removed its
  row commits (`OpContext.discard`), and `storage:sweep` deletes daily what no row names and is a day
  old; a schema test fails on a storage-key column the sweep does not read.
- **`OPS-PUBLISHED-EDITS`**: an agent's change to a published subprocessor's end date waits for its
  person and must be the only change.
- **`CONSOLE-SUBMIT-GUARD`**: every enhanced console form holds a second submit; the other buttons are
  `aria-disabled` without the muted look, the pressed one `aria-busy`.
- **`INVITE-REPEATS`**: a single-use token per rendering of the invite form; an address with a live
  grant or an open request is skipped and reported; a refused batch and skipped addresses do not count
  against the hourly limit (`consumeRateLimitIfItFits`, one statement).
- **`QUESTION-MAIL-AGE`**: an unsent question is withdrawn after seven days, and the Reply-To is used
  only when the IdP's claim is exactly one address.
- **`PACK-GET`**: the public pack is built by a POST from a native form; GET and HEAD answer 405 and
  build, record and spend nothing. The gated archive's busy sentence no longer claims several are
  being built.
- **`LIMITER-IPV6`**: every per-address limiter counts an IPv6 client by its /64, the OAuth authorize
  endpoint's included.
- **`LABEL-PATTERN-CHECK`**: `domain_label_pattern_normal` (0045) refuses a pattern not in normal
  form; the migration normalises existing rows first and drops a non-normal duplicate of a normal one.
  `access_rule` is matched in process through `patternMatches` and has no such check.
- **`ACTIVITY-RESTORE-IN-TIME`**: documented and closed; §14 now also says how a long transaction
  elsewhere on the cluster holds the feed back and how to find it.
- **#105's choices to check** (the pack's button label, its route, the colour lift's two light-theme
  hovers): accepted as built.
- `self-hosting.md` §7a listed seven of ten jobs; it lists all ten.

**What the follow-up round asked, and the review of #112.** Each decided conservatively and closed
the same day; each fix with a test seen failing first.

- **`QUESTION-MAIL-EXACT`**: the drain no longer claims a question older than seven days, so none goes
  out late while the six-hourly sweep has yet to withdraw it.
- **`PURGE-AFTER-COMMIT`**: kept inside the transaction, and the reason is at the call. A failed
  erasure fails visibly and is run again (a missing object counts as deleted in both adapters); after
  the commit a failure would leave a signed agreement, which names the person, in storage for a day.
- **`SWEEP-EMPTY-DATABASE`**: the sweep checks the whole store before deleting anything, and deletes
  nothing, logging an error, when the database names none of the old objects or leaves more than 100
  unnamed. §6 says what it can and cannot tell apart.
- **`JOBS-FIRST-TICK`**: every job first runs after its interval or a minute, whichever is shorter.
- **`GRANT-ROLE-BACKFILL`**: kept as `approver`. No release holds an agent grant (agents arrive with
  #99), so the backfill reaches development databases only.
- **`REFUSAL-EXPIRED-NOISE`**: an access token refused only because it expired is not recorded.
- **`CONSENT-LABELS`**: Approve and Cancel, as on the screen the owner pointed at.
- **`ACTIVITY-REBUILD-ORDER`**: both suites of `activity-rebuild.test.ts` sit in one unshuffled suite;
  seven seeds over files and tests pass.
- **Review of #112, agents half.** A sign-in refused for want of a role left the person's console
  sessions alive, so one left open could consent a new agent with the old role; they end too. A
  SCIM deactivation locks the staff row before reading the live grants, and approving a consent reads
  `disabled_at` under the lock it takes, so the two cannot leave a live grant between them. A SCIM
  revocation names the token as its actor. A client's name loses every control and format character
  and both separators, and sits in `<bdi>`; its homepage shows only on its own host or a subdomain.
  §16, `run.ts` and the schema said a demotion reaches an agent at once; it reaches it at the next
  sign-in, and the consent sentence now says an agent may do less if the role is lowered.
- **Review of #112, the other half.** An invitation with nothing in scope is refused before its token
  and the hour's limit are spent, and an address refused once its turn came is given back
  (`refundRateLimit`). The Agents page's three forms are guarded. The storage check's comment no
  longer says the adapter needs no listing.

### Closed 2026-12-10

**The clear-out (#103–#108).** Every entry that was open and could be done without a decision
outside the project, closed with its evidence.

- **`UNIT-FOUR-OFF`.** The likely class, not the original failure: `rule-tier-monotonicity`'s
  exhaustive sweep took 3.6–5.4s under load and timed out against vitest's 5s default in three of
  five `pnpm check && pnpm test:unit` runs, with the failure text captured this time. The original
  was four tests in four files with nothing else running, which this does not reproduce. The sweep
  and the cold mail import carry a 20s budget of their own and the suite's default stays 5s.
- **`INT-SHUFFLE-ONE-OFF`.** Not reproduced in three shuffled runs (seeds 7, 1234, 98765) with
  failure capture on, while four other suites ran on the machine. With the five earlier probes, eight
  green attempts; nothing to act on, and the capture script stays for a recurrence.
- **`AUTH-FLAKE`.** Not reproduced in five full e2e runs under heavy load with traces retained.
  Closed unexplained, as the entry above is: five green runs do not rule out a rare failure, and a
  recurrence now leaves a trace.
- **`TWO-SERVERS`.** The `origin` project's server runs with `RUN_MIGRATIONS=false` and
  `RUN_JOBS=false`: the database is migrated before either starts, and its job runner drained mail
  and swept rows under the main server's specs.
- **Two flakes found on the way and fixed.** `delivery-outcome-plan.test.ts` (and `queue-plan`'s
  identical gap): `enable_sort = off` does not cover incremental sort, so the plan depended on the
  run's statistics. And a second submit before the page reloaded was refused as stale, with the
  first save's late result wiping what the second said (posture and `admin-requests` both failed so).
  That was the product's defect, not the test's: the eight versioned editors now hold every other
  submit until a save's reload has ended (`guardSubmit`), and `submitAndWait` waits for the same
  mark. The audit paging case pages its own events under an action filter, out of reach of
  late commits; its cause is the probable one, the trace having been lost.
- **`OPS-1A-MINORS`.** A confirmation claims, runs and records in one transaction with the operation
  as a savepoint, so a crash leaves it undecided, and a failure is audited as `pending_action.failed`;
  a rejection, a grant's rejections and the expiry sweep are each one transaction too. The hourly
  cleanup sweeps `oauth_token` rows that can no longer matter, keeping the spent tokens of live grants
  for reuse detection; those are kept for the life of the grant, without bound. A refresh token
  presented again within ten seconds gets one more token set instead of revoking the grant, and each
  refresh token records the one it came from: once both sets of a twice-used token have been renewed,
  two parties hold the grant and it is revoked. A consent submitted twice makes one grant, the overview
  shows no agent item while MCP is off, and `ops-pending.test.ts` expires only its own rows.
- **`OPS-FK-MISS-FIELD`.** Operations declare `foreignKeyFields` beside `uniqueField`; posture's link
  document, a certification's certificate document, a document's category and access groups, and a
  control's group and evidence fail on their own field.
- **`OPS-DOC-DRAFT-ACTION`.** A return to draft logs `document.unpublished`, read as "returned … to
  draft". Old `document.archived` rows with `status: draft` are left as written.
- **`PORTAL-DARK-ACCENT-HUE`.** `withLuminance` lifts a colour onto a grey of the target luminance
  plus its offset from grey instead of blending it toward white; contrast is unchanged and the default
  teal's dark accent is `#2fa1c0` (was `#7f99a5`). Pinned in `theme-tokens.test.ts`.
- **`PORTAL-HOME-COPY`.** An optional home heading and introduction per locale in the branding
  setting, falling back to the product's text in that locale; audited by field name.
- **`PORTAL-NARROW-HEADER-HEIGHT`.** Below 900px the header's navigation is one scrolling strip, and
  Tab scrolls a partly hidden link fully into view, which Chromium does not do by itself.
- **`PORTAL-PUBLIC-PACK`.** `/{locale}/documents/pack`: every public document's file for the locale in
  one ZIP, sharing "Download all"'s all-or-nothing bundle code; public, no cookie, `no-store`, ten an
  hour per address (per /64 for IPv6), disallowed in `robots.txt`, 404 without a locale in the path,
  with a build slot of its own that is held until the download has been read, abandoned or timed out.
- **`REQUEST-INFO-BRANCH`.** "Send a question" mails the requester the text, with the asking staff
  member as Reply-To (else `STAFF_NOTIFICATION_EMAIL`, else none, and then the mail asks for no
  reply). The first template to show a staff address to a requester, by the owner's decision. The
  queued mail is the question's only copy, so a purge erases it; without a mail server the rail says
  the question stays queued until one is configured. The question, its event and its mail are one
  transaction, guarded against a second send by `access_request.question_asked_at` (migration 0044),
  and deciding the request withdraws a question still unsent.
- **`INVITE-BULK`.** Up to 50 addresses, each invited or refused on its own with one grant, event and
  mail apiece; the recipients' domains are shown before and after. One staff member invites at most
  200 addresses an hour.
- **`REDESIGN-ROW-AFFORDANCES`.** `DataTable` has one row-action column: one action drawn as itself,
  several behind a `…` popover; Review/Open on the queues, Open/Revoke on grants, and A1-11's avatar.
- **`LABELS-FULL-SCAN`.** `labelIdsForDomain` reads only the facts a domain can match, through the
  existing pattern index, and still decides every match in `patternMatches`. A domain longer than a
  DNS name is looked up for nothing.
- **`ACTIVITY-SCAN`.** `/api/v1/activity` pages on `audit_event_xid`, an append-only table a trigger
  fills with each event's inserting transaction id, under the same horizon, so a late commit is still
  delivered; a table rather than a column, because backfilling a column rewrites every row's `xmin`
  and would re-ship the archive and egress. A cursor issued before this change stays valid until the ids are first rebuilt.
  A first page at 1M events costs
  about 8ms (756ms before, same machine). After a restore or a move to another server the stored ids
  belong to the old one: `tools/rebuild-activity-ids.js` re-derives them and records that it did, consumers start again
  without a cursor, and `self-hosting.md` §6 gives the order, data-only restores included. A cursor
  carries the generation of the ids it was issued under, so one from before a rebuild is answered 400
  rather than passing over events, and a database whose ids do not fit its server is refused with 503
  and named in the log at boot instead of serving part of the ledger. CI runs it
  and `tools/migrate.js` in the built image, which also caught that `migrate.js` never shipped.

**`OPS-PHASE-1C` — the JSON API.** `POST /api/v2/<operation>` serves every registered operation
through `runOperation`, for a bearer token issued for the resource `<BASE_URL>/api/v2`, with its
protected-resource metadata, a generated OpenAPI 3.1 document at `/api/v2/openapi.json`, `no-store`
answers, `MCP_RATE_LIMIT_PER_MINUTE` in a bucket of its own, and refusals audited as
`api_v2.call_refused`. A grant stays one resource: asking for both is refused `invalid_target`, and
the consent page names the one it opens. The token endpoint no longer defaults `resource` to `/mcp`:
omitted, it is the code's or the grant's own (RFC 8707 §2.2). `ops-parity.test.ts` checks the OpenAPI
document names exactly MCP's tools.

**`OPS-DELETE-MODE-RACE` — an agent's delete decided its mode before the transaction.** The
runner now decides an agent's mode inside the operation's own transaction, and every delete's
`current` reads its row `FOR UPDATE` (`documents.delete_file` locks the document), so a publish
racing the delete is waited for and the delete asks for confirmation. A pending action is written
in that transaction and the `confirmation_required` thrown after it commits. Pinned by
`ops-certifications.test.ts`'s "a delete racing a publish…", which fails with either half removed.

**`OPS-PHASE-1B` — six more content types on operations.** Not every one: `updates` and
`agreements` wait for the later phases under *Deferred by design*. Control groups, certifications,
subprocessors, posture statements, document categories and documents (with `set_status`,
`upload_file` and `delete_file`) are operations and MCP tools, and each console route sits on
`formAction` and in `ops-parity.test.ts`'s list (`uploadFile` is hand-written over `runOperation`
because it is multipart, and is exempt by name). Publishing, withdrawing and deleting published
content wait for the person, as the owner's decisions D1–D4 set out. **D5 narrowed the console:**
`control.group_id` and `document.category_id` cascade, so the old `remove` actions destroyed
everything inside a group or category; deleting a non-empty one is now refused, console and agent
alike. A certification's issuer became optional and the portal omits "Audited by" without one. Agent
uploads need `BODY_SIZE_LIMIT` of at least `MAX_UPLOAD_MB × 4/3 + 1M` (the default is now `40M`).
`OPS-1A-MINORS` is untouched: none of its items was reached.

### Closed 2026-12-09

The backlog pass of 2026-12-09: every small, concrete entry, in #85–#95 and the two backlog changes. Decisions
taken by the owner that day are named where they settled an entry.

**`SEQ-TEXT-ORDER` — filed and fixed the same day (#85).** The activity API, `buildBatch` and
`rebuildBatch` projected `seq::text AS seq` and then ordered by the bare name, which binds to the
output column, so rows sorted as text while the keyset compared the bigint. One transaction crossing
a power of ten, cut by a page or batch boundary, lost the rows below the cut for good. The column is
qualified; regression tests in `api-activity.test.ts` and `auditsink-reader.test.ts` write one
transaction across a digit boundary and fail on the old ordering.

**The copy rewrite's visuals list (#86).** The invite form names languages; waiting times below an
hour read in minutes; Insights names documents by title and lists rankings without the label
style's capitals; mail dates are formatted in the mail's locale at render time, so queued rows
benefit; the subscription notice names the language an item fell back to; the Overview's "Not
behind" also reads the oldest event no batch has taken (an integration test fails without it).
**No `SMTP_URL`**, decided by the owner: no requester flow can complete without mail — an
unconfirmed request never reaches the console and the invite page never shows its link — so the
request and subscribe pages show a notice with the operator's contact address in place of their
forms, the home page, footer and updates page drop their subscribe and "we email you" lines, and the
console says so in an attention item and in the invite and deny hints. Checked on a server started
without `SMTP_URL`.

**`CONSOLE-GUIDED-FLOWS`, three of its items.** The branding action hint names the primary colour
(#83), the security contact hint introduces security.txt, and a rejected response time says why
(#86). The entry stays open for the rest.

**`INVITE-COUNT-ZERO` — already fixed when it was checked.** `inviteRequester` counts an inert
grant's scope with `countGrantScope` (#45), and `tests/integration/invite.test.ts` pins it. The entry
described the code before that change.

**`AUDIT-NO-NEWER` (#87).** An `afterSeq` cursor reads ascending from the cursor and reverses, so
both directions return newest first; the newest page offers no Newer, a hand-edited cursor included,
and the export follows the same cursor. Integration tests fail with the old ordering.

**`NDA-VERSION-RETIRE-UNREACHABLE` (#88), decided as a control.** The version page retires a
published version (`nda_template_version.retired`, refused for a draft, idempotent); the newest
version still in force takes over, or the grants requiring the agreement are blocked. The
agreement-level retire confirmation was untrue and now says what it does; its meaning is
`AGREEMENT-RETIRE-MEANING`.

**`PORTAL-UNNAMED-CATEGORY` (#88), decided as a refusal.** A category is saved only with a name in
the default language; an existing nameless one is flagged on the list. The portal is unchanged.

**`PORTAL-REVIEW-MINORS` (#90).** Every line checked against the code; the fixes and missing tests
landed, with each new test failing on the old code where it guards a fix. What is a decision rather
than a fix is `PORTAL-REVIEW-REMAINDER`.

**`NDA-TEMPLATES-SWEEP` (#89).** Every case gets a unique slug and deletes only what it created,
versions before templates, after listing every table that references both. The suite passes shuffled
at seeds 11 and 4242.

**`E2E-DB-LEAK` (#89).** Provisioning drops `trustcenter_e2e_*` databases with no connections whose
directory is more than 12 hours old (`pg_stat_file`), without `FORCE`, so another session's live run
is never dropped; `e2e-db-sweep.test.ts` pins the rules.

**`MAILPIT-PIN` (#89).** The Testcontainer reads its image from `compose.dev.yaml`; the two copies
had already drifted (v1.34.1 against v1.31.0). The same file's literal NUL byte, which made grep and
git treat it as binary, is written as an escape since this change.

**`ACTIVITY-COST` (#89).** `tests/bench/activity.bench.ts` measures the admitted request; the numbers
and what they mean are `ACTIVITY-SCAN`. The bench is also what found `SEQ-TEXT-ORDER`.

**`AGREEMENT-RETIRE-MEANING` (#93), decided as a removal.** Version retirement (#88) is the one
mechanism. The agreement-level `?/retire`, its button and confirmation, the list badge, the
`nda_template.retired` audit action and the `nda_template.retired_at` column (migration `0039`) are
gone, with no compatibility shim: the project is pre-1.0 and not in production use.
`self-hosting.md` had said retiring an agreement stopped it being proposed or required, which it
never did; it now describes version retirement.

**Four lines of `PORTAL-REVIEW-REMAINDER`, decided by the owner (#93).** A 404 that declares no
caching is made `no-store` in `handle`, so an empty section is never stored as one
(`api-guard.test.ts`, and both serial specs assert it). The header and footer compare the
organisation name with the stored default (`DEFAULT_ORGANIZATION_NAME`, now in `content-types.ts`)
rather than the localised `site_title`. A dark-ground-only logo leaving the header as text is the
logo rule working, and stays. Non-canonical `?access=` spellings stay separate cache keys: any extra
query parameter splits the cache the same way, so a redirect for this one buys nothing.

**The rest of `PORTAL-REVIEW-REMAINDER` (this change), decided by the owner.** The entry is closed.
- *Stale navigation after a client-side navigation:* accepted. The pages carry a 60-second shared
  cache, so the navigation is never fresher than that anyway, and a link to a section emptied
  mid-visit ends in the designed 404 inside the shell.
- *A row's action at narrow widths:* the home register now does what the documents page does, the
  action under the title below 900px and no wrapper for a row that offers nothing.
- *"Last updated" ignoring translations:* saving a translation stamps its record's `updated_at` for
  the six types the portal dates (`translation-touch.test.ts`, failing without the `touch` call).
  Updates are left out, because they count from the day they went out. Categories are left out as
  decided, because a rename or reorder changes no document's content; groups and agreements are not
  dated on the portal at all.
- *"Download all" memory:* at most two archives build at once per process (`claimBundleSlot`), about
  800 MB at peak; a third request is sent back to `/access?bundle=busy`, which says why, rather than
  answered with a status page the link would leave the person on. `self-hosting.md` states the
  sizing.
- *The over-long-word NOTICE:* search strips runs of 512 or more non-space characters before
  `to_tsvector`, which removes every word Postgres would refuse (2048 bytes is at least 512
  characters). The test that captured it also found a NOTICE on every single-word search, from an
  empty head parsed as a tsquery; the head is now left out. `search.test.ts` fails on either.
- *`maxlength` in UTF-16 units:* closed as harmless. The browser can only be stricter than the
  server, which truncates at 200 code points rather than refusing.
- *Home coverage:* a public document with no file offers nothing at either width, and a posture
  statement's section link goes while its section is absent, each asserted in
  `portal-home.serial.spec.ts` inside its own test rather than in the shared seed, so no other
  spec's counts move.

**German "Besucher" (#93), decided as "Besuchende".** All eleven strings; the glossary's participle
forms now hold throughout, and `messages-glossary.test.ts` rejects the old word.

**Editors' locale tabs (#94).** The tabs and stacked pane headings name each language by its endonym
in a `lang` span, as the invite form and the portal switcher do. Specs already selected the tabs by
test id, so the change added assertions rather than rewriting selectors.

**`MINIO-IMAGE` — filed and fixed the same day (#95).** The integration suite's S3 server image
stopped being pullable anonymously: Chainguard's free tier garbage-collected the pinned digest within
a week and then refused layer downloads for `latest`, and `minio/minio` and `quay.io/minio` refuse
anonymous pulls. CI failed on every branch while machines with the image cached stayed green. The
suite now runs `pgsty/minio`, a community fork of the same server, pinned by release tag and digest.

### Closed 2026-12-08

**Subsystem E — SCIM, as deprovisioning only (issue #5).** `/api/v1/scim` behind a `scim:write`
token. A deactivation disables the staff member, revokes their sessions in the same transaction as
the `staff.disabled` event, and refuses their next sign-in. Roles stay with the groups claim, so
`staff_user` keeps one writer for role and profile and SCIM writes only `disabled_at`. Users are
matched on `userName` against `OIDC_USERNAME_CLAIM`. There is no `DELETE`: SvelteKit's CSRF check
refuses a body-less server-to-server `DELETE` before any hook runs and cannot be relaxed per route,
so `self-hosting.md` §15 has operators untick Entra's *Delete* action instead. Each rule in
`scim/users.ts` was mutated and caught by `scim-users.test.ts`. `scim.spec.ts` ends a live browser
session end to end, and fails when the update skips enforcement.

**`EGRESS-FANOUT-FLAKE` — attributed: a transaction open elsewhere on the server hides what a test
just wrote.** The audit log's three readers (the audit sink's `buildBatch`, egress `fanOut`, the
activity API) read only below the horizon, the oldest transaction still open anywhere on the
server. Any test that wrote events and read them back at once assumed nothing else was open, and
`egress-fanout.test.ts`'s own `beforeEach` stated the same assumption for its endpoints' starting
cursor. #70 found the mechanism through `auditsink-ship.test.ts` failing in CI, and
`auditsink-reader.test.ts` failed once the same way during #71's Postgres 19 runs.

Reproduced rather than argued: a throwaway setup file holding a transaction for the first 300 ms
of every test failed **34 of 94** tests across five files, every one by finding nothing where its
own rows should have been. With the fix, all 94 pass under it, and the suite is green at three
shuffle seeds.

The fix is in the tests, because leaving those rows for a later tick is the readers' design:
`tests/helpers/horizon.ts` (moved out of the audit sink's helpers) waits before every read that
expects rows just written, and at the start of each test in the files that place a cursor at the
horizon. The guard tests read *during* a transaction they hold on purpose, so they cannot wait
there; the start-of-test wait clears the horizon before they begin, which leaves only a
transaction that starts mid-test, a far narrower window. What held the horizon on CI was never
seen, and `awaitHorizon` names the holders if it ever times out.

### Closed 2026-12-07

Three open decisions, taken by the repository owner on 2026-12-07.

**`REQUEST-INDEX` — `/request` is indexable.** Decided like `SUBSCRIBE-INDEX`: the form holds no
secret and is what a visitor searching for a report should land on. It carries a canonical URL and
hreflang alternates and is listed in the sitemap unconditionally, beside `/subscribe`.
`tests/e2e/request.spec.ts` and `portal-00-empty.serial.spec.ts` pin both halves.

**The console does not take the theme's colours** (`CONSOLE-GUIDED-FLOWS`' open decision). Kept as
built: the console shows the operator's logo and name only, in one tested palette, and the settings
page keeps telling operators it is unaffected. Spec §4.5's accent and action ramps for the console
are withdrawn.

**`PORTAL-DECISIONS-TO-CONFIRM` — every item confirmed as built.** Sign-out ends the trust center's
session only, so `/admin` signs the browser straight back in while the identity provider's session
lives; the subscribe page's "We use this address only for these updates" stands as the operator's
commitment; the slashed zero stays; a portal whose published controls are all "not applicable" has no
Security controls section; and the confirmation sentences that presume a mail server stay as they
are, accepted for a deployment without `SMTP_URL`.

### Closed 2026-12-03

**`PORTAL-UNKNOWN-URL-404` — closed the day it was filed.** An address no route matches now gets
a root `+error.svelte` in the portal's look (the operator's theme, the logo or name, a way back to the
overview), tested in `portal-shell.serial.spec.ts` and both sweeps; findings S-1.

**`PORTAL-DESIGN-PASS` — closed by the portal design and theme project.** Spec
`specs/2026-12-02-portal-design-and-theme.md`, built 2026-12-03 in sixteen tasks on
`feat/portal-design-and-theme`. All four things the entry said a pass owed were decided: the portal
has its own primitives (`src/lib/components/portal/`) rather than adopting the console's;
`portal/Badge.svelte` was already gone (`35156d6`), and the portal's pills are now `StatusPill` and
`AccessPill`, both with a word for every status; `--tc-primary` no longer composes
with `--ui-accent` at all, because `/branding.css` overrides the light and dark accent ramps (and a
new action ramp) under `:root:root` and the token layer never names an operator colour; and the dark
palette answers the entry's hard half by deriving dark grounds from the token layer with the
operator's accent and action ramps carried over, leaving surface and ink to the light theme. Evidence:
`tests/e2e/portal-a11y.serial.spec.ts` (128 axe cases, every route and state under both themes and
schemes), `tests/e2e/portal-overflow.serial.spec.ts`, and the screenshot comparison in
`plans/2026-12-02-portal-design-findings.md`.

**`PORTAL-TYPE-RESIDUE` — closed by giving the portal its own type scale.** The three residues were
all consequences of the portal sharing the console's ladder; spec §5.1 scopes a portal scale to
`.portal-shell` instead (`06fa5f2`): page title 34px, section heading 26px, body 15px, lead 16.5px.
Portal form controls are drawn by `PortalField` and the portal's own input classes, so they sit at the
portal's body size without touching the console's `Field` or `Panel`. The `<h2>`-to-title proportion
is now designed (26 to 34), and body copy is 15px.

**`NOTICE-GLYPH-COLLISION` — remainder closed: `Field`'s validation error no longer draws the
triangle.** Phase 4 had narrowed the entry to `Field` alone. `9e203a1` gave both `ui/Field.svelte` and
the portal's `PortalField` a `CircleAlert` for a field error (spec §8: "a mark distinct from the
warning triangle"), so the triangle now means `warn` everywhere and phase 4's rule — tone decides the
shape — holds without exception.

### Closed 2026-09-11

**`DOC-TAKEDOWN-IS-DELETE` — closed by making it a ladder rather than a swap.** 2026-09-11. The block
now offers A6's `Unpublish document` on a published document and the delete only once it is already
down, with the reversible rung needing no checkbox and the irreversible one keeping its own. The
entry's instruction — *"the reversible half may exist already… check that before designing anything"*
— was the whole job: `Archive` was a header button posting to `?/setStatus` ten lines above the block
that offered the delete, so this was a block pointed at the wrong action rather than missing
machinery. The header's Archive folded into the block so one operation has one control.

**The guard is in the action, not only in the markup.** A hidden control is not a refusal, and
`?/remove` destroys every stored file; it answers 409 for a published document, and the e2e case POSTs
past the screen and asserts it — reporting 200 with the guard removed. Reasoning in §9.5.

**And the delete's copy gained a sentence `AUDIT-SUBJECT-UNREADABLE` is what earned.**
`document.deleted` declares no slug and the row is gone, so after a delete every audit event about
that document reads as "a document" — the trail survives with nothing left to name. A real cost of the
irreversible rung, invisible until the subject sentence made it legible, and now stated before the
operator ticks the box.

**`INDEX-NULLS-ORDERING` — closed, and the guard asserts the plan rather than the index's name.**
2026-09-11, drizzle/0034. `.desc().nullsFirst()`, so `audit_event_published_idx` matches the
`ORDER BY seq DESC` `lastPublishedAt` actually writes. `tests/integration/publish-plan.test.ts`
asserts the **absence of a `Sort` node** — a name assertion passes on an index that has stopped
helping, which is the entire failure mode — and against the old index it reported `Sort Key: seq DESC`
sitting on top of the scan, so the defect was reproduced before it was fixed.

The SQL is copied from `lastPublishedAt` rather than captured through a drizzle logger, which is the
one departure from `queue-plan.test.ts` and is forced: that query is raw `db.execute`, so there is no
logger seam. The copy is load-bearing rather than incidental — the index is partial, and Postgres
matches a partial index by comparing predicates, so a copy that drifts fails the case instead of
quietly measuring something else.

**`INT-SHUFFLE-ONE-OFF` — the instrumentation it asked for exists; the entry itself stays open.**
2026-09-11. The entry's own first instruction was *"capture the full output before anything else"*,
and `pnpm test:integration:shuffle` now runs the json reporter alongside the default one so
`failureMessages` reach `.test-logs/` whatever happens to stdout. `playwright.config.ts` gained
`trace: 'retain-on-failure'`, which `AUTH-FLAKE` has been asking for since phase 4 — it wants the URL
its assertion received, and there was no trace configured at all. Neither costs anything on a green run.

**It paid for itself within the hour, on a flake that was this repository's own.** A shuffled run at
seed 3 reported `1 failed | 590 passed` through a grep that ate the text — the entry's exact shape —
and the new script named the case on the first re-run: `audit-subject-names.test.ts`'s erasure case
purged the requester the other cases shared, so it could only ever run last, and
`--sequence.shuffle.tests` does not promise that. Seed 1 had ordered it favourably. Fixed by giving
the case its own requester; 591 passing at seeds 3, 1, 7 and 11.

**The 31-test cascade the entry is actually about has still not recurred**, so it stays open — but the
next occurrence is now diagnosable, which is what it asked for.

**`AUDIT-SUBJECT-UNREADABLE` — closed by building A5's sentence, and the 32px followed.**
2026-09-11. The SUBJECT column reads `l.reiter revoked s.oyelaran@zollern.example` for every one of
the 91 actions `META_KEYS` declares, and the rows measure 32px where the wrapped uuid gave 49.25 —
mutation-checked in both directions, because phase 5's `density` prop was never the problem and a
passing height assertion proves nothing unless it fails on the old cell. §9.4 carries the reasoning;
what follows is what the entry itself asked and what the answers turned out to be.

**The renderer is smaller than the entry expected, and the reason is worth keeping.** "A summary
renderer across the 91 actions" suggested 91 pieces of prose. In fact **39 of the 91 actions already
carry their subject's name in `meta`** — `pattern`, `slug`, `key`, `name`, `version` — frozen as it
read on the day, which is *better* than a join for the reason `access/attribution.ts` gives about
rules: today's lookup answers a different question than the ledger was asked. Two more need nothing
at all, because their `subject_id` already is the name. So the vocabulary factors into 31 verb
templates, 26 nouns and 13 clauses rather than 91 sentences.

**The personal-data invariant turned out to shape the design rather than obstruct it.** The join is
confined to exactly what §10 forbids the event to hold — four tables, plus two that resolve through to
a requester — and it is bounded at seven index probes that do not grow with the page, so `queryEvents`
and its keyset on `seq` are untouched and a page whose names are all in `meta` never reaches the
database at all. Nothing was added to `meta`.

**Erasure, the part A5 does not draw, reads `erased requester`.** Branched on `purged_at`, and the
blanked `purged-<uuid>@invalid` address is never selected on a purged row — printing it would have
been worse than the uuid it replaced. One asymmetry is recorded in §9.4 rather than papered over: a
null `actor_id` is ambiguous between *erased* and *never identified* by construction, since
`purgeRequester` nulls the column and an anonymous public download writes the same state.

**Three defects only the capture found**, which is the entry's own lesson restated: the count clauses
read "1 documents"; the nowrap cell pushed A5's SOURCE column off the end of the table; and the German
perfect parked the participle exactly where truncation starts, so the first German capture read
*"… hat die Anfrage von p.kowalski@…"* with `genehmigt` gone — the sentence naming everything except
what happened. All 31 German templates are preterite now, verb in second position.

**What stays open.** `A6-7` — the document editor's History rail — was filed as "follows A5-1". The
mechanism it was waiting for now exists, so its reason changes rather than disappears: that rail and
the two actor-keyed requester rails each fix one axis of the sentence by context, so the full sentence
would repeat the same word down the column, and A6-7 draws a different arrangement for exactly that
reason. A second arrangement is a decision, not a flag.

**`REDESIGN-MOCKUPS-MISSING` — closed by the files arriving, and by the comparison they unblocked.**
2026-09-11. The A-series is in `docs/design/admin-redesign/` as `A1.png`–`A10.png` plus `A1d.png`, the
dark variant captioned "token redefinition only". Each carries its own caption bar naming the screen,
the route, the viewport, the locale and what it demonstrates, which turned out to matter: three of
phase 6's tasks were rewritten once it was read, including one whose conclusion was backwards.

**What the entry was really blocking, answered.** It named two things phase 4 had to decide without
the figures, and both are now settled — by the figure, not by argument:

- **A3's rail hints.** There is no "one-line sentence under each of the three block headings". A3 puts
  a short right-aligned note *beside* the heading — `OR DENY` carries "Reason is sent to the
  requester", `OR ASK FOR MORE INFORMATION` carries "Stays pending" — and the panel's intro does the
  explaining.
- **A4's segments.** Not Live / Blocked / All. A4 draws **Active · Expiring soon · Ended · All**, and
  its own arithmetic settles their shape: 38 + 104 = 142, so Expiring soon is a subset of Active. The
  vocabulary shipped in `4782716`. The *default* did not — A4 highlights Active while listing a
  revoked row and a blocked one under "6 of 142 shown", which is its All count, so its row list is a
  sample rather than evidence about what rests.

**And one the entry did not anticipate: the figures contradict the build about a breakpoint.** A9's
caption says "Unter 1024 px … wandern die Spalten in die Detailansicht", while the grants columns
were declared `hideBelow: 'md'` — 768px. They shed 256px later than the shell becomes a nav strip, so
at 900px the console drew A9's strip with the columns A9 sheds still in the table. Fixed in
`4782716`; the assertion that should have caught it was checking at 640px, below both breakpoints, and
now checks at 900.

The full comparison is `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`: 63
differences across nine figures, 18 fixed, the rest filed or amended. Two figures the harness cannot
photograph and both for good reasons — A8's reveal is one-shot and dismissed by the navigation that
would capture it (worked around by minting inside each pass), and `/admin/_states` 404s outside dev by
§9.9's design while the harness runs the production build.

### Closed 2026-09-10

**`QUEUE-JOIN-BEFORE-LIMIT` — closed by the partial index the entry named, and the ordering had one
more trap in it than the entry knew.** 2026-09-10. `drizzle/0033` adds `access_request_created_idx`
on `created_at DESC` partial on `status <> 'unverified'` — the predicate written exactly as
`listRequestsForAdmin` writes it, since Postgres matches a partial index by comparing predicates.

**The trap: `NULLS FIRST`, not Drizzle's default.** `.desc()` emits `DESC NULLS LAST`, and a bare
`ORDER BY created_at DESC` means `DESC NULLS FIRST`. Postgres treats those as different orderings
even though the column is `NOT NULL`, so the first version of this index was *used* and the planner
still sorted — every measurement unchanged, nothing failing, the whole benefit gone. It was caught
because the test asserts the absence of a `Sort` node rather than the presence of the index name.

Measured on a probe database of 40,000 requesters and 40,000 requests, on the caller the entry named
— `/admin`'s embedded queue, five rows:

| | Buffers | Execution |
| --- | --- | --- |
| Before (seq scan both sides, hash join, top-N sort) | 1,151 | 44.18 ms |
| After (`Index Scan using access_request_created_idx` → nested loop on `requester_pkey`) | 18 | 0.27 ms |

Ordered rows off the index are what let the limit apply *under* the join: five requesters fetched by
primary key, instead of a hash of all 40,000 built to print five names.

**What did not change, deliberately: the unlimited read.** The Requests screen under *All* fetches
every row, and hashing the requesters is the right plan for that — 1,151 buffers, and no index makes
fetching everything cheaper. The entry was always about the Overview's five.

`tests/integration/queue-plan.test.ts` guards it by EXPLAINing the SQL `listRequestsForAdmin`
actually emitted — captured through a query logger, so drift on *either* side breaks it — with
`enable_seqscan` and `enable_bitmapscan` off, which turns the question from "what will the planner
choose on five rows" into "can this plan be produced at all". A bitmap scan uses this index and sorts
anyway, which is why it is disabled too: allowing one would have let the `NULLS LAST` version pass.
Both cases were watched failing with the index removed.

**`GRANT-DETAIL-MISSING` — closed by building the route, which is what §7.4 had been promising.**
Phase 4, 2026-09-10. `/admin/grants/[id]` exists, and the columns A9 sheds below `md` — Firma and
Erteilt — land there, alongside what the list cannot hold: the term, the acceptance deadline, the
requirement set with each agreement's disposition, and §4's blocked reading in full.

The shape of the resolution matters, so that nobody re-opens this looking for a missing button: the
route is **read-only**. Revocation stays on the list, where the one write path and its frozen
`grant-revoke-{id}` test id already are. The uuid parameter is validated with zod before it reaches
Postgres — an unvalidated one is a cast error and a 500 — and a non-uuid is a 404, asserted.

**`OVERVIEW-RECENT-FULL-SCAN` — closed exactly as the entry said the honest fix would be.** Phase 4,
2026-09-10. `ListRequestsOptions` gained `statuses` and `limit`, both applied in SQL, and
`recentRequests` became a caller that asks for its segment and its five rows rather than a filter
over the whole queue. Both callers now share one query, so the second query that could have disagreed
with the queue was never written.

A2 was the measurement the entry was waiting for: rebuilding the queue meant the same filter had to
exist server-side anyway for the segment pills' counts, at which point pushing it down cost nothing.
What this did **not** fix is the join order — the limit still sits above the `requester` join — which
was measured and filed as `QUEUE-JOIN-BEFORE-LIMIT`, and closed the same day by the index it named.

**`OVERVIEW-PUBLISH-SCAN` — closed by a partial index, and the gain was measured rather than
argued.** The Overview's "last published" runs `WHERE action LIKE '%.published' ORDER BY seq DESC
LIMIT 1`; a leading `%` is unindexable and nothing indexed `action` at all, so the planner walked
`audit_event_seq_unique` backwards until it met a publish row — cost proportional to every event
written *since* the last publish, on an append-only table that is never pruned.

`drizzle/0032` adds `audit_event_published_idx` on `(seq DESC)` partial on the same predicate the
query writes, character for character: Postgres matches a partial index by comparing predicates, so
the two have to stay identical or the index is silently unused.

Measured on the dev database at 40,000 events written since the last publish, in a rolled-back
transaction:

| | Buffers | Execution |
| --- | --- | --- |
| Before (seq scan, 40,018 rows removed by filter) | 2,070 | 3.54 ms |
| After (`Index Scan using audit_event_published_idx`) | 2 | 0.05 ms |

The two-buffer cost does not grow with the ledger, which was the point — the before-cost did,
forever. Two integration cases now cover the read itself, which nothing did: that the date follows
the newest publish of any type, and that an action ending in something else does not become it. Both
fail when the suffix is changed.

Proving it needed the fixture inserted publish-first: `audit_event`'s append-only trigger refuses an
UPDATE, which is the invariant working exactly as drizzle/0003 and 0004 intend.

### Closed 2026-09-09

**`NAV-FIT-ZERO-MARGIN` — the assertion it described no longer exists.** Phase 1 measured the nav at
`scrollHeight` 723 against a 722.5 box and recorded that `admin-audit.spec.ts` passed only because it
compared against `Math.ceil(box.height)`; the fragility named was a Chromium bump, a CI font-metric
difference, or one more nav entry flipping a rounding call.

Phase 2's scrolling nav is the designed fix this entry already pointed at, and it closes the entry by
removing what was fragile rather than by widening a margin: the height comparison is gone. §7.2's
three properties replace it — the nav scrolls, the pinned header and footer do not move when it does,
and the last entry is reachable — and none of them compares a `scrollHeight` to a box. The
replacement assertions carry a comment saying what they replaced, so a future reader does not "fix"
the old one back. The nav now seats 20 entries deliberately over-flowing rather than 19 fitting by
three pixels.

### Closed 2026-09-08

**`AGREEMENTS-SPEC-FLAKE` — reproduced, attributed, and it is not the correctness defect it looked
like.** The entry was right to record it rather than dismiss it, and right that it needed reproducing
first: "a publish that succeeds when a locale is incomplete is a correctness claim."

Reproduced at **1 failure in 18 full e2e runs**, and **0 in 12 isolated runs of the spec alone** —
which is the signature of a client-side settle race, not of a server that published something it
should have refused.

**The publish was refused. The refusal was overwritten before it could render.** `submitAndWait`
resolves on the POST response, not on the `invalidateAll` + `applyAction` that `use:enhance` runs
after it. This case fired `?/saveBody` and then `?/publish` back to back, both actions write the same
`form` store, and `version-incomplete` renders on `form?.field === 'publish'` alone — so a
late-landing *save* result replaced the *publish* result and the element never appeared. The sibling
case ("a version cannot be published twice") already documents this exact race and guards against it
by waiting for a settled badge; this one never did.

Fixed the same way — the case now waits for the saved body to appear in the preview before
publishing. It also gained the assertion the flake made everyone want: that the version is still
`Entwurf` afterwards. `version-incomplete` alone only says the refusal was *displayed*; the badge says
the publish did not happen, and nothing previously told those two apart. Asserted as the positive
`Entwurf` rather than `not.toHaveText(/wirksam/)`, because a negated matcher is satisfied by an
element that is missing entirely.

Proved to bite by deleting the `VersionIncomplete` guard from `publishVersion` and rebuilding: the
case fails, and only it. 12 full e2e runs green afterwards — which is evidence, not proof, for a
failure that ran at 1 in 18; the mechanism above is what the confidence actually rests on.

**`TELEMETRY-PROVIDER-TIMEOUT` — diagnosed, and it was not the SDK import.** The entry named the
measurement to take (time the awaited import); taking it disproved the hypothesis it was meant to
confirm. Timed separately under a full-suite run:

| Step | Under full-suite load |
| --- | --- |
| The seven awaited SDK imports | 79–131 ms |
| `startTelemetry` entire | 100–232 ms |
| The second, guarded call | 1 ms |
| **`shutdownTelemetry`** | **4.3–11.0 s** |

Against a 5-second default, so the budget was being spent almost entirely on shutdown. **The cause is
`startTelemetry`'s four observable queue-depth gauges** (mail, egress, and one per audit sink). A
metric reader's shutdown performs a final collect, which invokes every observable callback, and each
of those dynamically imports `db/instance` plus its domain module — deliberately, so that importing
telemetry never reaches for a connection. In a unit run those imports are cold and go through Vite's
module runner while sixty-odd other files compete for the machine, so what the case was really timing
is four cold imports of the data layer.

Building the same two providers with **no instruments registered** shuts down in ~1 ms, which is what
rules out the exporters and the dead discard port that the file's own comments spend most of their
length reasoning about.

**A test-environment cost, not a product defect:** in a running deployment those modules are long
since warm and the gauges query a live database. The case now carries an explicit 30-second timeout
and the measurement above as its comment; the alternative — not registering the gauges — would test
something other than what ships. Six consecutive full unit runs green afterwards, against 3 failures
in 6 before.

**One product observation, recorded rather than actioned:** `shutdownTelemetry` issues four database
queries during process termination. That is fine while the database is reachable, which on SIGTERM it
normally is. Worth knowing if shutdown ever needs to be fast on a deployment whose database is already
gone.

**`META-OPERATOR-TEXT` — decided: the four fields keep publishing what an operator typed.** Ruled by
the repository owner on 2026-09-08, on the flagship case — the uploaded `filename`, which is the
hardest of the four because in practice it often carries a customer or deal name
(`acme-dpa-signed.pdf`) and its only home is the audit row. The audit invariant spec §10 states is
about **requester** personal data, confined to `ip`, `ua` and `actor_id`; none of these four fields is
requester data, and a record that cannot say which file was uploaded is not an audit trail.

The other three follow, and one of them the entry had wrong. `event_endpoint.name` and
`api_token.created`'s `name` are operator labels, strictly less sensitive than the filename that was
just preserved. **`subprocessor.updated`'s `dpaUrl` is not the exposure the entry claimed**: it is
rendered as a public `<a href>` on `/subprocessors` for every published row
(`src/routes/(portal)/subprocessors/+page.svelte`), so whatever is in that column is already served to
anonymous visitors. Publishing it to `activity:read` adds nothing. The "in some deployments a
pre-signed link" concern is real, but it is a concern about putting a pre-signed link on a public
page, not about the audit log — and it belongs to whoever writes that column, not here.

**`META-ID-LISTS` — decided: the convention is right, and the two editors now follow it.** Ruled by
the repository owner on 2026-09-08. The `control` and `update` editors published `evidenceCount` and
`subprocessorCount` on the reasoning that "the audit log must not accumulate id lists it cannot query
on", while `document.updated`, `api_token.created` and the access-decision events all published
theirs — the log was inconsistent about the same kind of fact. A count is the lossy side of that
inconsistency: "three documents became evidence for this control" cannot answer *which*, which is the
question an audit of a compliance claim actually asks.

`control.updated` / `.published` now publish `evidenceIds`, `update.updated` / `.published` publish
`subprocessorIds` — renamed from the control form's `evidence` so that every id set in the published
shape is spelled `...Ids`. No new guard was needed: `tests/unit/audit-meta-keys.test.ts` resolves each
editor's `meta` override statically and compares it to `META_KEYS` in both directions, which was
confirmed by leaving one declaration stale and watching two cases name the exact key, in both
directions, unprompted.

**`UPLOAD-REPLACE-E2E` — a replacement upload is now driven by a browser.**
`tests/e2e/admin-upload.spec.ts` uploads a second file to the same document and locale and asserts
both rows survive, that `is_current` moved, and that it moved to the *right* row — the two uploads
carry different page counts, so "a row flipped" and "the correct row is current" are distinguishable
claims rather than one. It also asserts the operator-visible half: the `Aktuell` badge sits on v2 and
not on v1.

**The mutation is the interesting part.** Deleting the clearing step from `addDocumentFile` does not
produce two current rows — `document_file_current_idx` rejects the second insert, so the replacement
**silently does not happen**: one row, still v1, still current, and the grant holder keeps receiving
the old bytes. Only the new case fails; the pre-existing single-upload case passes throughout, which
is exactly why this gap survived. The database invariant and the transaction that maintains it are
two halves of one guarantee, and now something fails when they part company.

**`REPORT-ACCEPTANCES` — the access report now carries acceptances and grant scope.** Design §4's
third and fourth bullets, both of which `reportBody()` had been disclaiming in the PDF's own "Scope of
this report". `CompanyDetail` gained `acceptances` (template slug, version, template SHA-256 and the
signatory's typed name) and three scope fields per grant (`tiers`, `groupSlugs`, `documentCount`), and
the scope statement's disclaimer is gone — a statement that under-claims is as wrong as one that
over-claims, and a unit case now forbids the old sentence returning.

**The one real decision was which column to filter acceptances on, and it is a trap worth recording.**
`nda_acceptance.company_domain` exists, is indexed, and is the obvious filter — and it is wrong.
`purgeRequester` blanks `requester.company_domain` but deliberately leaves `nda_acceptance`'s identity
columns standing under the Art. 17(3)(e) exemption, `company_domain` among them. So an erased person's
acceptance row still reads `acme.example` after the purge, and a domain-keyed query would put their
typed name into the one document spec §4.1 promises they are absent from. The query filters on the
`ids` list instead, the same mechanism grants and downloads already relied on.

That is proved rather than argued: an integration case purges a requester, asserts the acceptance row
*survives in full* — domain column included, which is what makes the domain filter a leak rather than
a style preference — and then asserts it is absent from `companyDetail`. Swapping the filter to
`company_domain` fails exactly that case.

The company page does **not** render acceptances, and drops the field explicitly rather than spreading
`detail`: a load's return value is serialised to the browser whether a component reads it or not, and
an acceptance carries a typed name and a template hash.

Coverage: 6 unit cases (including the scope-statement regression guard and a hostile `typed_name`,
which reaches the report through a different field than the requester name and is exactly how escaping
gets forgotten for one of them), 3 integration cases, and the e2e report case extended to assert the
new sections survive PDF layout — proved to bite by deleting the section and watching only that case
fail. `access_report.generated` gained `acceptanceCount`.

**`CSV-FORMULA` — the audit CSV export emitted live formulas.** Closed by reproducing it first, and
the reproduction corrected the entry: it named `meta` as the carrier, and `meta` cannot be one —
it serialises to `{…}`, and every other column is an id, an action name or a timestamp. **`ua` is the
carrier**, and it is worse than the entry claimed, because a User-Agent is attacker-controlled free
text arriving at an *unauthenticated* surface. `tests/integration/audit-export.test.ts` drives the
whole chain — a subscribe POST carrying `User-Agent: =cmd|'/c calc'!A0`, then the export handler —
and the red run produced the row verbatim:

```
"1","2026-09-08T06:45:37Z","system","","subscription.requested","subscription","ee65…","10.14.60.113","=cmd|'/c calc'!A0 MARKER-…","{""topicCount"": 1}"
```

That is stored injection from the public portal into whatever an auditor opens the file in. Quoting
was never a mitigation: a spreadsheet strips a field's quotes *before* deciding the cell is a formula.

`csvField` now prefixes a value leading with `=`, `+`, `-`, `@`, TAB or CR with an apostrophe, inside
the quotes, with the quote-doubling still applied after it. It moved to a sibling
`audit/export/csv.ts` — the `filter.ts` precedent — so the rule is testable as a rule.
`tests/unit/audit-csv.test.ts` pins the trigger set and, as importantly, the fidelity cases: a trigger
character anywhere but the front is left alone, and the export's own nine other column shapes are
untouched. Proved by mutation: removing the guard fails 10 of 13 unit cases and the integration case;
narrowing the set to `=+` alone fails exactly the `-` and `@` cases.

The apostrophe costs fidelity, taken deliberately — the original is recovered by dropping it, and no
column of this export legitimately begins with a trigger character, so only a hostile value pays.
