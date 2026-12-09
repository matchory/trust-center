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

### Visuals project — found during the copy rewrite (2026-12)

Things the copy rewrite could not fix with words alone, collected for the visuals and UX projects
that follow it.

- **Invite form, "Sprache der Einladung" lists locale codes** (`de`, `en`) instead of language names.
- **Request provenance reads "wartet seit 0 Std." in the first hour.** Below an hour it should say
  minutes, or nothing; that is a formatting branch, not a string.
- **Insights lists document slugs and domains in letter-spaced capitals** (`PENTEST-MXFDF4HV-…`,
  `ACME.EXAMPLE`). Capitals make an identifier harder to read and turn a domain into something it is
  not; the guide's "eyebrow" smell. Document rows should show the document's name, not its slug.

- **Mail dates are ISO strings.** Every mail payload formats dates with `toISOString().slice(0, 10)`,
  so German mail reads "endet am 2027-01-08". The payload should carry the date and the template
  should format it in the mail's locale.
- **The subscription notice says "in another language" rather than which one.** `isFallback` carries
  no language, so the fallback label cannot name it ("nur auf Englisch verfügbar") as the glossary
  asks.
- **The Overview's "Not behind" reads only shipments.** `auditSinkBacklog` asks whether a queued part
  of the log has waited past six hours; if cutting batches itself stops, it keeps saying "Not
  behind" while the integrations page's unqueued count grows. The badge should also consider the
  age of the oldest unqueued event.
- **German "Besucher" against the glossary's participle forms.** The portal and console say
  "Besucher" twelve times where the glossary otherwise prefers "Anfragende"-style forms
  ("Besuchende"). A wording decision rather than a defect.

- **Without `SMTP_URL` the requester flow cannot complete, and the copy still promises mail.** It is a
  supported configuration, but every requester step runs on mail: the confirmation link ("ein
  Bestätigungslink ist unterwegs"), the resume link (`resume_notice_body`,
  `portal_request_resume_*`), subscriptions, and on the admin side the invite ("erhält einen
  Anmeldelink") and the denial reason ("erhält diese Begründung"). Mail is queued and never drained,
  so each of these sentences is false there. The copy cannot fix it without hedging every
  deployment's sentence; the portal and console need to know mail is off and say so, or not offer
  the flows. Found by the copy rewrite's mail check and its final review.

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

**`WITHHOLD-MARKER` — a consumer is not told that a key was withheld.** From 2026-09-07's
withholding work, recorded in the inbound-API spec §12.4. At the *write* the names of dropped keys are
recorded on the event (`metaKeysDropped`); at the *read* nothing distinguishes "this event has no
`errorDescription`" from "it has one you cannot see". Publishing the withheld *names* would be
harmless, but no consumer has asked, and inventing the field before there is a reader is how a
surface grows.

### Product gaps

**`INVITE-BULK` — invitation is single-recipient.** Decided on 2026-09-07: ship one at a time, with
the primitive shaped so bulk is a loop over it (`inviteRequester` is one transaction per invitee, and
its docstring says so). Design §9.4 says "bulk invitation covers the reverse direction", and the
direction is now covered; the batch is not. What bulk adds is where the sharp edges are — partial
failure, per-recipient audit events, and one paste mailing a document set to the wrong company.

**`INVITE-WAIVERS` — "agreement already on file": staff cannot record that a company already has
an NDA or contract in place.** From 2026-09-07; widened on 2026-12-03 into its own piece of work, the
third of the three the portal design spec names (`specs/2026-12-02-portal-design-and-theme.md` §1,
§13). Today an invitation records the full proposal as `required`, and the reasoning in the code holds:
an approver waives because they weighed a request against a paper NDA already on file, and an
invitation weighs nothing. The gap is that the product has nowhere to *say* a paper agreement is on
file, so the people at a company that signed one on paper are asked to click-sign a second. The work
is a record (company or domain, which agreement, from when, by whom, with an audit event), a console
surface for it, and a rule for when that record satisfies an agreement requirement on a request, an
invitation or an existing grant. It touches how access is decided, which the portal project
deliberately did not, so it needs its own spec before code.

**`INVITE-COUNT-ZERO` — a group- or tier-scoped invitation that is waiting on an agreement mails
"0 document(s)".** From 2026-09-07. The count comes from `countGrantDocuments`, which counts what a
*live* grant confers, and an inert grant confers nothing yet. It is the same shape
`mail_request_acceptance_required_body` already has, so it is not new — but the invite is a colder
first contact than an approval, and "access to 0 documents" is a poor one. The fix needs a
non-live variant of `grantCoversDocument`.

**`DASHBOARD-EMPTY-FUNNEL` — the funnel panel renders five labelled zero counters rather than an
empty state.** From the analytics plan, 2026-09-07. Every other dashboard panel
(`admin_dashboard_downloads`, `_demand`, `_companies`) falls back to `EmptyState` when its window
holds nothing; the funnel panel never does, because it always has exactly five rows to show — three
of the five other panels' cards are lists that can be empty, and the funnel is five named cumulative
counters that cannot. Judged correct during review (a list of labelled zeros — Submitted 0, Verified 0,
Approved 0, Denied 0, Granted 0 — is self-explanatory where a blank list is not) and recorded here
only so the choice is visible rather than reading as an oversight.

**`AUDIT-NO-NEWER` — the audit log pages backwards and cannot page forward again.**
Phase 5, 2026-09-10. §9.4 says "Cursor display and Newer/Older keep their contract", but only Older
exists: `queryEvents` takes `beforeSeq` and nothing else, so an auditor three pages deep has to clear
the filter and start over. Not invented in phase 5, on §8.5.3's precedent — A2 draws a `withdrawn`
status, no such status exists, and a layout phase is the wrong place to add behaviour that needs its
own test surface.

The fix is small and known: an `afterSeq` on `AuditFilter`, ordered `seq ASC` and reversed in JS
before it is returned, plus a `Newer` link built the way `older` already is. What makes it worth
doing deliberately rather than incidentally is the cursor's edge: the newest page must not offer a
Newer link, and "am I on the first page" is not answerable from a keyset cursor alone without asking
for one row more in the other direction — the same trick `+page.server.ts` already uses for Older.

**`TYPE-DESCRIPTION-WEIGHT` — A10's 300 weight for descriptions is specified and unimplemented.**
Phase 1, 2026-09-08. `--text-base--font-weight: 300` was removed because the portal's body copy uses
`text-base` and would have rendered public prose at weight 300 (a change phase 1 was not supposed to
make). The console's descriptions are `text-sm` today — `PageHeader` at `size="md"`, which every admin
call site uses, and `Panel` — so nothing carries the 300 now. Whoever moves descriptions to
`text-base` in a later phase applies the weight at those call sites.

**`REDESIGN-DEFERRED-SURFACES` — global search, the notification bell, staff last-sign-in, and
requester withdrawal.** Phase 1, 2026-09-08. The mockups draw the first three in the console header
and the fourth as a request status; none has any data model behind it, and all four were deliberately
left out rather than stubbed, because an inert search box is a promise the console does not keep.
Search needs a cross-entity keyset query with its own exposure question (an approver must not find
what their role hides); the bell needs a per-staff read model and a decision about what is worth
interrupting somebody for; last-sign-in is an audit-surface decision, not a column; withdrawal needs a
migration, a public route and an audit action. Each is a phase of its own.

**Re-read in phase 6, 2026-09-11, and left open unchanged.** §12 scheduled these four as entries for
phase 6 to file; phase 1 had already filed them here, so phase 6 filed nothing and checked instead
that the figures still show what this entry says they show. They do — A1 draws the search field, the
bell and "Last sign-in 4 Sep, 16:20" in its top bar, and A2 draws a `Withdrawn` status. The fifth
entry §12 named, the portal pass, was the one genuinely missing and is now `PORTAL-DESIGN-PASS`.

**`PORTAL-HOME-COPY` — the home page's title and lead cannot be edited by the operator.** Portal
design spec §13, 2026-12-03. The title is "How {organisation} protects your data" (or "How we protect
your data" with the default name) and the lead is a fixed product sentence, because the figure's
"supplier data" was Matchory's wording and a generic string had to work for every operator (§6.2).
An editable pair needs two translatable fields in the branding setting (or a small content type),
fallback to the product strings when empty, and the same length care the overflow sweep gives the
organisation name (`tests/e2e/portal-overflow.serial.spec.ts`).

**`PORTAL-PUBLIC-PACK` — no "Download the public pack".** Portal design spec §2 non-goal and §13,
2026-12-03. P1 draws the button; it was not built. It would be the public-tier sibling of "Download
all" (`src/lib/server/delivery/bundle.ts`): every public document's current file for the locale in
one ZIP, one `document.downloaded` event per file, the same all-or-nothing rule and size ceiling, on
the public `/api/documents/…` path rather than under `/access`. Decide first whether a pack is
cacheable (public files are not watermarked) and how it is rate-limited, since it is reachable
without a session.

**`CONSOLE-GUIDED-FLOWS` — the admin forms reworked for non-technical staff.** The second of the
three pieces of work the portal design spec names (§1), 2026-12-03. Not designed yet; it re-tunes the
console screens and decides whether the console adopts the product typeface (§4.5 deferred that
here). The task reviews of the portal project deferred these console-facing items to it:

- The branding settings' hints say "accent" where the field label says "Primary colour".
- Several settings hints run longer than the one sentence §9 asks for.
- "security.txt" appears as a visible term on the settings page; an operator who has not met RFC
  9116 needs it explained or named in words.
- The typeface inputs carry no per-field line saying what a visitor sees.
- An invalid response time on the access settings page marks the field invalid but shows no message.
- Posture statements have a plain list and editor (§7.1); their guided treatment was left to this
  project.

**`PORTAL-DARK-ACCENT-HUE` — in dark mode the accent reads grey-blue rather than the brand's
colour.** Findings S-2, 2026-12-03. The dark ramp lightens the accent for contrast against the dark
canvas, and with the default `#1c6b80` the result is a desaturated blue-grey on links, the action
button and the panel's top rule. Contrast holds (0 axe violations in 64 dark cases); the brand is
what gets lost. The light ramp had the same problem for the accent surface and was fixed by deriving
from a grey plus half the brand's offset (CLAUDE.md, Styling); the dark ramp needs the same kind of
decision, pinned by the literals in `tests/unit/theme-tokens.test.ts`.

**`PORTAL-NARROW-HEADER-HEIGHT` — at 390px the header takes three to four rows before the page
title.** Findings S-3, 2026-12-03. Name, two rows of navigation, language and button: about 180px in
English and 250px on the gated pages, where the signed-in address and "Sign out" add a row. Spec §6.1
ruled out a menu button **(call)**, so the repair is a design decision: a horizontally scrolling
navigation strip (the console's §7.4 pattern), moving the language switch into the footer at narrow
widths, or accepting it.

**`PORTAL-UNNAMED-CATEGORY` — a document in a category with no name is requestable but not listed.**
Findings S-4, 2026-12-03. `listPublicDocuments` skips a category with no name in any locale, so its
published documents are absent from the documents page, the home count and search, while the request
page deliberately still offers them (its load says so) without a summary. Decide which is right:
refuse a nameless category in the console, or list its documents under a fallback heading.

**`PORTAL-REVIEW-MINORS` — minor findings the portal project's task reviews deferred.** Collected
2026-12-03 from the ledger's "minor (deferred)" lines, each checked against the code on that date;
the ones a later task fixed are left out. One line each.

*Theme and settings*
- `app.css` declares the three `--ui-action*` dark aliases twice in the `prefers-color-scheme` block.
- `fontFaceCss` iterates `Object.entries(fonts)` without re-checking the weight keys (the schema
  restricts them).
- Branding action reads organisation name and the three colours straight from the form, so a
  submission missing one fails generically instead of keeping the stored value.
- A font `put` sits outside the try that discards written keys, so a storage exception mid-loop
  leaves earlier uploads behind.
- The two new access-settings audit events fire only on change (their neighbour fires every save)
  and no test asserts they are recorded.
- Untested: a failing storage delete not failing the save; the branding audit meta shape; the dark
  logo route's 404 for a missing object; the stored-value warning on load; the security.txt expiry
  date on the settings page; the preview link target.
- The accent-surface hue test covers two teal inputs only.
- `securityTxt` does not run the base URL and locales through its control-character check (both are
  validated config).

*Shell and pages*
- The header compares the organisation name with the localised `site_title` to decide whether to
  show "Trust Center" twice.
- With only a dark-ground logo set, the footer shows it while the header shows the name as text.
- The navigation may be stale after a client-side navigation until a full load.
- 404 responses for empty sections carry no cache-control header.
- The home page and the documents page treat a row's action differently at narrow widths.
- Non-canonical `?access=` spellings are separate cache keys for the same content.
- `portalLastUpdated` ignores translation edits and category changes.
- `StandPanel.svelte` imports a type from `#lib/server`.
- Subscribe and manage pages nest a group inside a section, so the name is announced twice; a
  fieldset and legend would be quieter. The request page has the same doubled announcement.
- A subprocessor's legal entity is hidden when it equals its name.
- `Intl.Segmenter` is constructed per call in `plain.ts` and `search.ts`.

*Request, access and delivery*
- The request action spends its rate limits before refusing an empty scope.
- "Shared with…" shows when only waiting rows exist, and the end date ignores waiting documents.
- The agreement page's description meta is the agreements list's lead.
- "Download all": peak memory about twice the 200 MB ceiling and no per-address concurrency bound;
  the 180-character entry-name cap counts UTF-16 units, not bytes; `bundleReadyDocuments` carries a
  `record` test hook in its production signature.
- Bundle tests reach public-tier, draft and inert ids only indirectly.

*Search*
- A word over 2047 characters in published content raises a Postgres NOTICE per search.
- The field's `maxlength` counts UTF-16 units where the server counts code points.
- A negation-only query matches broadly within public rows.
- The structural tier test would notice a wrong three-tier list only through `toContain`.

*Tests*
- `cleanupPortal` deletes stored files before the rows that name them.
- `security.spec.ts`'s `afterAll` is not wrapped in try/finally.
- `seo.spec.ts` still says an anonymous visitor to `/admin` is redirected to the portal (it now goes
  to `/auth/login`).
- No test for a posture link's file-for-locale fallback, for topic headings shown as written, or for
  the pinned German update-kind labels.
- Home coverage gaps: a public document without a file, a section link dropped when its section is
  absent, a panel holding only the status row, a heading-only update body.
- The access helper pushes the pending email onto the cleanup list only after `signIn` returns.
- Over-long doc comment lines in `access/documents/[fileId]/+server.ts` and on `PORTAL_TIERS`.

**`NDA-VERSION-RETIRE-UNREACHABLE` — §4's first drift has no operator-reachable mechanism.** Phase 6,
2026-09-11. §4 says a live grant becomes blocked by one of exactly two drifts, the first being that
"the effective version was retired", and `effectiveVersion` does filter on
`nda_template_version.retired_at`. **Nothing writes that column.** `?/retire` on an agreement sets
`nda_template.retired_at`, a different column `effectiveVersion` never consults, and the version page
renders a badge for a state no code path produces. Every test that needs a blocked grant writes the
column directly (`blocked-grants.test.ts`, `overview.test.ts`, `nda-templates.test.ts`), and so does
phase 6's screenshot seed.

The reading is sound and the derivation is right — this is about the operator's half. Either version
retirement becomes a control on the version page, or §4's first drift should say that it is reachable
only by a locale change and a direct write. Worth deciding rather than leaving: an operator who
retires an *agreement* today may reasonably expect the grants requiring it to start reporting as
blocked, and they do not.

**`REDESIGN-ROW-AFFORDANCES` — the figures give every row an action and an identity; the console gives
it a link.** Phase 6, 2026-09-11. Four findings that are one piece of work: A1's and A2's per-row
`Review` button and `Open →` link (A1-10, A2-3), A4's per-row `…` overflow menu (A4-7), and the
circular initials avatar every figure draws on a requester row (A1-11). Today the requester's email
is the only link in the row and there is no action on it at all.

Filed rather than fixed in phase 6 because it is a `DataTable` question before it is a screen
question — a row action column that four screens share, with a decision about what it holds when a row
has one affordance and what it holds when a row has four. Doing it per screen is how the four come to
disagree.

**`REDESIGN-STRUCTURAL-GAPS` — four readings a figure draws that the console has no mechanism for.**
Phase 6, 2026-09-11. This entry was filed holding fourteen rows the screenshot pass verdicted FIX,
on the argument that each was *a screen rebuilt rather than a defect repaired*. Ten of them were
repaired in `1827475` — A5's row disclosure, header line and second search box; A1's embedded table
header; A3's provenance sentence; A6's panel order; A7's two columns, field groups and logo control;
and A9's narrow-width operator block. What is left is what needs something the build does not have:

- **A1's page-header actions** — `Export audit` and a filled `Review 4 requests`, where the Overview
  has none. The second is a primary action on a screen whose whole subject is a queue, so it is a
  decision about what this page is *for* before it is a button; §11's one-filled-button rule then
  decides what happens to the tile that currently carries that job.
- **A1's "Portal & delivery" rows** — the figure draws four readings with status dots (Public portal
  / Webhook / Syslog / Untranslated content) against the build's three without (Last published /
  Audit delivery / Missing translations). The figure names each sink separately where the build
  reports delivery once, and it gives every row a status dot, which is a per-row health state
  nothing computes today.
- **A3's "What was asked for" definition list**, including the annotation naming the closest rule a
  domain did not match. That annotation is the piece with no mechanism: it needs a nearest-pattern
  search over the rule set, which is a different question from "which rule matched".
- **A6's editable visibility rail** — tier, groups and portal order as controls in the rail rather
  than fields in the left-hand form. Two forms writing one document, or one form spanning two
  columns; either is a decision about `saveMetaAction`'s shape, which is why phase 5 declined to
  generalise it.

The full comparison, row by row with verdicts, is in
`docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`. A reader picking this up
should start there rather than from this paragraph.

**`REQUEST-INFO-BRANCH` — A3's third branch exists and sends nothing.** Phase 6, 2026-09-11.
Under `OR ASK FOR MORE INFORMATION`, hinted *"Stays pending"*, A3 draws `Send a question` — a third
submit beside Approve and Deny that **mails the requester** and leaves the request in the queue. The
branch itself is built: `?/requestInfo` posts to the same form, `decideRequest` writes
`info_requested` while deliberately leaving `decided_at` and `decided_by_staff_id` null, and
`OPEN_REQUEST_STATUSES` counts the row as still waiting. What is missing is the mail —
`decide()` says so in a comment of its own: *"`info_requested` is a question, not a decision, and this
phase has no template for it — the operator follows up out of band."*

So the work is a mail template, the question text the operator types reaching it, and a decision about
what the requester's **reply** does — which is the part that makes it a phase rather than a button,
because a reply has nowhere to land today. Until then the rail says so on the screen rather than
implying a question was sent.

**An earlier draft of this entry said the state was unreachable from the rail. It was wrong** — the
submit was there all along, and the claim was written from the figure and the status vocabulary
without opening `+page.server.ts`.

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

**`INT-SHUFFLE-ONE-OFF` — 31 integration tests failed once under shuffle, and it has not reproduced.**
Phase 3, 2026-09-09. A backgrounded `pnpm test:integration --sequence.shuffle.files
--sequence.shuffle.tests --sequence.seed=7`, run immediately after a full e2e suite in the same
shell, reported `7 failed | 51 passed` files and `31 failed | 536 passed` tests. **The failure text
was lost** — that command piped through `grep`, so only the summary lines survive, which is the
first thing to fix if it recurs.

Probed rather than dismissed: five subsequent runs at the same seed are green, including one that
reproduces the exact sequence (full e2e, then the same shuffled command). So the seed is not the
variable, and this reads as contention rather than as an ordering bug — 31 failures across 7 files
is the signature of connections or timeouts, not of 31 independent assertions. CI runs integration
*before* e2e, so the order that produced it does not occur there.

**This entry is a hypothesis and should read like one.** Nobody has seen the errors. If it recurs,
capture the full output before anything else — **`pnpm test:integration:shuffle` now does that for
you** (2026-09-11), writing `failureMessages` to `.test-logs/` through the json reporter whatever
happens to stdout. Use it rather than piping the plain command through `grep`, which is how this
entry lost its evidence in the first place.

**`UNIT-FOUR-OFF` — four unit tests failed once, across four files, and the text was lost.**
2026-09-11. A `pnpm lint && pnpm check && pnpm test:unit` chain reported `4 failed | 900 passed`
across four files. **The failure text did not survive**: the command piped through `grep` for the
summary line, which is the third time in one session that `INT-SHUFFLE-ONE-OFF`'s exact mistake has
eaten the evidence, and the reason that entry's instruction is worth obeying literally.

Probed rather than dismissed, per CLAUDE.md's closing paragraph: **five subsequent runs are green** —
three standalone, and two through the same `pnpm check && pnpm test:unit` sequence, since `check`
recompiles `src/lib/paraglide/` and rewriting a module four files import is the only shared-state
hypothesis the shape suggests. Nothing else was running. So this is unexplained rather than
unreproducible, which is the honest distinction and the one `EGRESS-FANOUT-FLAKE` already draws.

**Four failures across four files is a shared-module signature, not four independent assertions** —
the same reading that made `INT-SHUFFLE-ONE-OFF` look like contention. The unit suite has no database
and no server, so the candidates are narrow: the compiled Paraglide output, or vitest's own module
graph.

**If it recurs, capture before anything else.** The json reporter works here exactly as it does for
integration: `pnpm test:unit --reporter=default --reporter=json --outputFile=.test-logs/unit.json`
writes `failureMessages` whatever happens to stdout. Do not pipe the plain command through `grep`.

**`AUTH-FLAKE` — `auth.spec.ts:92` fails occasionally under full-suite load, undiagnosed.**
Phase 4 §6.2 disproved the contention hypothesis and ruled out silent retries (`retries` is 0). It did
not reproduce in three full runs or twenty single-worker repeats. The next attempt should capture the
received URL from a real full-suite failure before changing anything. `--repeat-each` is not a valid
stressor for this suite — workers collide on the shared `admin` fixture account. **Note for the next
attempt:** the e2e servers now run `build/index.js` with `ORIGIN` set, and each test gets its own
client address, so the environment this was last chased in no longer exists. Re-establish the failure
before trusting any earlier reasoning about it. **`playwright.config.ts` now sets
`trace: 'retain-on-failure'`** (2026-09-11), so the next real failure leaves a trace holding the URL
this entry has been asking for — there was no trace configured at all through three attempts.

**`NDA-TEMPLATES-SWEEP` — the last table-wide sweep in the integration suite.**
`tests/integration/nda-templates.test.ts` still deletes `nda_template_version` and `nda_template`
wholesale in `beforeEach`/`afterAll`, and its fixed slugs (`mutual`, `reseller`) depend on that sweep.
`UNSCOPED-DELETES` scoped the other four files on 2026-09-07 and proved it by counting rows across
sixteen tables afterwards (all zero); this one was left because scoping it means giving every case a
unique slug, and it never failed across twelve shuffled seeds. One instance of a closed class.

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

---

## Deferred by design

Not tasks yet. Each is a decision somebody has to take before it becomes one, and each has its
argument in a spec.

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
