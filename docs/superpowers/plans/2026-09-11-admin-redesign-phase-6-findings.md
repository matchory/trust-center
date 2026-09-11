# Phase 6 — what the screenshot pass found

The sweep §12 schedules. Captures under `screenshots/<pass>/<slug>.png`, produced by
`tests/e2e/shots.spec.ts` with `SHOTS=1`; figures under `docs/design/admin-redesign/`.

Every row is a difference between a figure and the screen that shipped. A difference is not
automatically a defect — §13 settles the tie in advance: _"Where a mockup measurement and a real
string conflict, the string wins and the rhythm gives."_ The **Verdict** column says which way each
one went, under the triage rule in Task 5 of this phase's plan: **FIX** (the screen fails something
§2–§9 already states, and markup, a token or copy repairs it), **FILE** (the repair needs a
mechanism, a migration, a route or a decision the spec does not contain), **AMEND** (the figure and
the shipped screen differ and the shipped screen is right).

## How to read this document

**The headline is that the figures draw a more finished console than phases 1–5 built, and most of
the distance is not defect.** Three kinds of difference are mixed together below and the verdict
column is the only thing that separates them:

1. **Defects** — the build contradicts its own spec. There are fewer of these than the row count
   suggests, and they are the phase's real output.
2. **Decisions already taken** — a phase read the same figure, chose differently, and recorded why
   in a `**Amended in phase N**` paragraph. These are AMEND on sight; re-opening one is
   re-litigating a decision, which is not what a screenshot pass is for.
3. **Unbuilt richness** — the figure draws a mechanism nobody has built and no section scopes
   (readable audit subjects, a per-row avatar, an editable visibility rail). These are FILE. They
   are the largest group, and treating them as FIX is how this phase would turn into phase 7 without
   anybody deciding to start phase 7.

## Coverage

The seed was extended once, after a first pass against an almost-empty console produced two false
findings — A1-3 and A4-2 both reported as missing something the build renders only when there is
something to render. It now produces a blocked grant, one expiring inside the week, a revoked one and
therefore a populated attention registry. **An empty screen is not a cheap comparison, it is a
misleading one.**

| Figure | Captured | Note |
| ------ | -------- | ---- |
| A1 | `1440x900-en/overview.png` | Compared, against a console with all four tiles non-zero. |
| A1d | — | Not captured: the console's dark mode is a viewer preference, and the harness photographs the default theme. The top bar's Light/Dark/System control is itself a finding (A1-12). |
| A2 | `1440x900-en/requests.png` | Compared. |
| A3 | `1440x900-en/request-detail.png` | Compared. |
| A4 | `1440x900-en/grants.png` | Compared. |
| A5 | `1440x900-en/audit.png` | Compared. |
| A6 | `1440x900-en/document-detail.png` | Compared. |
| A7 | `1440x900-en/settings-branding.png` | Compared. |
| A8 | `1440x900-en/tokens.png`, `tokens-reveal.png` | Compared, reveal included. The reveal cannot be a manifest entry — it is one-shot and the walk's own `goto` dismisses it — so each pass mints its own token and photographs where the mint lands. |
| A9 | `900x900-de/grants.png` | Compared. The only figure drawn in German, and the only one at 900×900. |
| A10 | — | **Cannot be captured.** `/admin/_states` returns 404 outside dev (§9.9, deliberately), and the harness runs `build/index.js`. A10's type ladder was checked against `src/app.css` instead, which is better evidence than a screenshot — see A10-1. |

---

## A1 — Overview (§8)

| #    | What differs                                                                                                                                                                                                     | Verdict | Where it went |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A1-1 | The "Waiting for a decision" sub-line renders a **date** (`Oldest since 09/11/2026`) where §8.1's own table says **"age of the oldest"** and A1 draws `Oldest has waited 2 d 4 h`. `admin_overview_waiting_oldest` is `"Oldest since {date}"` through `formatDate`. This contradicts the spec, not just the figure. | FIX     | 4782716 |
| A1-2 | A1 gives the page two header actions — `Export audit` (secondary) and `Review 4 requests` (filled). The build has none.                                                                                           | FILE    | REDESIGN-STRUCTURAL-GAPS |
| A1-3 | ~~A1 tones all four tiles and the build tones only Waiting.~~ **Withdrawn — this was a fixture artifact.** The first capture had zero in every tile but the first; with the extended seed the Expiring tile is amber and Blocked is red, exactly as A1 draws. | ✓ | no action |
| A1-4 | Each A1 tile carries a small glyph top-right (arrow, wrench, clock, triangle). The build has none.                                                                                                                | FIX     | fab697d |
| A1-5 | A1's "Needs attention" header carries a **count badge** and a right-aligned hint. The build renders that hint as the empty-state body and has no count.                                                           | FIX     | fab697d |
| A1-6 | **Verified, and it diverges.** The registry now produces two items and ranks them. But each renders as a **bare underlined sentence**; A1 draws a severity glyph, a bold title, a detail line and a right-aligned action link per item. The collapse row is untested at two items (§8.2 shows the top two). | FIX | fab697d |
| A1-7 | **Verified good.** With data the Expiring tile reads `Simi Oyelaran` (§8.1's "nearest two by name") and Blocked reads `Agreement will not render`, verbatim as §8.1 specifies. | ✓ | no action |
| A1-8 | A1's "Portal & delivery" lists four rows with **status dots** (Public portal / Webhook / Syslog / Untranslated content). The build lists three without dots (Last published / Audit delivery / Missing translations). | FILE    | REDESIGN-STRUCTURAL-GAPS |
| A1-9 | A1 puts the segment tabs **inside** the embedded panel's header, on one line with "4 of 31 shown" and "All requests →". The build stacks them above the panel with the link on its own line.                       | FIX     | 1827475 |
| A1-10 | A1's embedded table carries SCOPE and WAITING columns and a per-row `Review` button. The build has REQUESTER / STATUS / RECEIVED and no row action.                                                              | FILE    | REDESIGN-ROW-AFFORDANCES |
| A1-11 | A1 draws a circular initials avatar per row, here and on A2/A3/A4. Nothing in the build does.                                                                                                                     | FILE    | REDESIGN-ROW-AFFORDANCES |
| A1-12 | The build's top bar carries a **Light / Dark / System** switcher that appears in no figure. A1's top bar is breadcrumb + global search + last sign-in + bell.                                                      | AMEND   | §7.3 |
| A1-13 | Global search, the notification bell and "Last sign-in" are absent. All three are `REDESIGN-DEFERRED-SURFACES`, deliberate. **Recorded once, as confirmation of that entry.**                                      | AMEND   | §7.3 |
| A1-14 | The nav shows 19 entries and scrolls; **API tokens and Audit log are below the fold** at 900px height. A1 seats 20 without scrolling and has no Insights entry. §7.2 accepts a scrolling nav, so the scroll is by design — but A1 and the build disagree about which entries exist. **Re-triaged FIX → AMEND:** the entry A1 lacks is Insights, which §9.8 adds, so the figure predates the route rather than declining it. | AMEND | §7.2 |
| A1-15 | Page description: A1 "…and what changed since you last looked", build "…and whether the portal is current".                                                                                                       | AMEND   | §8 |

## A2 — Requests (§9.1)

| #    | What differs                                                                                                                                              | Verdict | Where it went |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A2-1 | A2 has a **DOMAIN** column in mono (`acme.example`); the build has **COMPANY** instead. The domain is what a rule matches on, which is why A2 shows it.    | FIX     | 2b016ce |
| A2-2 | A2 stacks the requester cell — email in medium over `Name · Department` in faint. The build puts email and name side by side on one line.                  | FIX     | 2b016ce |
| A2-3 | A2 gives every row a `Review` button (pending) or `Open →` link (decided). The build makes the email the only link and has no row action.                  | FILE    | REDESIGN-ROW-AFFORDANCES |
| A2-4 | A2's RECEIVED is `5 Sep 09:12` — date and time, mono. The build renders `09/11/2026`, numeric date only.                                                   | FIX     | 2b016ce |
| A2-5 | Segment vocabulary and counts (`Pending 4 · Decided 27 · All 31`) **match** the build exactly.                                                             | ✓       | no action     |
| A2-6 | Page description differs; A2's names the auto-approved case explicitly.                                                                                    | AMEND   | §9.1 |
| A2-7 | A2 draws a `Withdrawn` status. That is `REDESIGN-DEFERRED-SURFACES`' fourth surface, deliberate.                                                           | AMEND   | §8.5 |

## A3 — Request detail (§9.2)

**This figure answers the first of the two questions phase 4 had to decide blind**, which
`REDESIGN-MOCKUPS-MISSING` named: _"A3's rail hints — the one-line sentence under each of the three
block headings, which no annotation specifies."_

The answer is that A3 has no such sentence. It puts a **short right-aligned note beside the
heading** — `OR DENY` carries _"Reason is sent to the requester"_, `OR ASK FOR MORE INFORMATION`
carries _"Stays pending"_ — and the panel's own intro does the explaining: _"Approving sends a
download link immediately and writes an audit event. It cannot be undone — only revoked."_

| #    | What differs                                                                                                                    | Verdict | Where it went |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A3-1 | The rail hints, as above — a note beside the heading, not a sentence under it.                                                    | FIX     | 1656535 |
| A3-2 | A3 draws a **third branch, "Send a question"**, under `OR ASK FOR MORE INFORMATION`, which keeps the request pending. **It exists** — `?/requestInfo`, writing `info_requested` with no `decided_at` — and what is missing is the mail A3 implies. Verified in `+page.server.ts` after an earlier reading of this row called the whole branch absent. | FILE | REQUEST-INFO-BRANCH |
| A3-3 | A3's header line is a sentence of provenance: `Received … · email verified … · waiting 2 d 4 h · no matching access rule, so it came to review`. | FIX | 1827475 |
| A3-4 | A3's "What was asked for" is a definition list (Company / Domain / Scope / Documents / Message) with the domain annotated `— matches no rule; the closest is *.acme-group.example`. | FILE | REDESIGN-STRUCTURAL-GAPS |

## A4 — Grants (§9.3)

**This figure answers the second question phase 4 decided blind**: _"§9.3 asked for a
`SegmentedFilter` and named none — Live / Blocked / All, defaulting to All, is phase 4's choice."_

A4 draws **Active 38 · Expiring soon 2 · Ended 104 · All 142, defaulting to Active.** The build ships
`GRANT_SEGMENTS = ['live', 'blocked', 'all']` with `DEFAULT_GRANT_SEGMENT = 'all'`
(`src/lib/admin-types.ts:60`). A9 corroborates in German: `Aktiv · Läuft bald ab · Beendet`.

This is a FIX rather than a FILE because the segments are a pure client-side predicate
(`matchesGrantSegment`) over rows the load already has, and `expiresAt` is already on every row — no
migration and no new query.

| #    | What differs                                                                                                                                                      | Verdict | Where it went |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A4-1 | Segment vocabulary and default, as above.                                                                                                                           | FIX     | 4782716 (vocabulary; the default stands — see the row) |
| A4-2 | ~~The build renders a `Blocked` badge instead of A4's sub-row.~~ **Withdrawn — another fixture artifact.** With a blocked grant present the build renders the badge **and** a full-width sub-row beneath its own grant, which is what A4 draws. What is genuinely missing is the sub-row's `Open agreement` action. | FIX | 1656535 |
| A4-3 | **Verified good.** The revoked row stays visible, struck through, with the revocation date under the badge. Only the *reason* is absent, and A4-4 covers that. | ✓ | no action |
| A4-4 | The revocation **reason** A4 draws does not exist anywhere: §9.2 already decided _"'and reason' comes out. No revocation reason is recorded."_                        | AMEND   | §9.3 (phase 4) |
| A4-5 | A4 has no page-level primary button. The build has a filled `Invite`.                                                                                               | AMEND   | §9.3 |
| A4-6 | A4's EXPIRES cell pairs the date with a remaining-days count (`10 Oct 2026 · 33 d`). The build renders the date alone.                                               | FIX     | 2b016ce |
| A4-7 | A4 has a per-row `…` overflow menu. The build has none.                                                                                                             | FILE    | REDESIGN-ROW-AFFORDANCES |
| A4-8 | Column header sort glyphs (`⇅`) appear on the build and in no figure. Sorting was brought forward from phase 5 by the repository owner's decision (§12).             | AMEND   | §9.3 |
| A4-9 | **§4's first drift has no operator-reachable mechanism.** §4 says a grant becomes blocked when "the effective version was retired", and `effectiveVersion` does filter on `nda_template_version.retired_at` — but **nothing writes that column**. `?/retire` on the agreement sets `nda_template.retired_at`, which `effectiveVersion` never consults. Every test that needs a blocked grant writes the column directly, and so does this phase's seed. The reading is sound; the way an operator reaches it is missing. | FILE | NDA-VERSION-RETIRE-UNREACHABLE |

## A5 — Audit log (§9.4)

| #    | What differs                                                                                                                                                                                                          | Verdict | Where it went |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A5-1 | **A5's SUBJECT is a readable sentence** — `l.reiter revoked s.oyelaran@zollern.example — contract ended`. The build renders a subject **type and a raw UUID** on two lines. This is the single largest divergence in the pass, and it is a mechanism: a per-action summary renderer across the 91 actions `META_KEYS` declares. It also runs into the personal-data invariant — a requester address is not in the event, so a readable subject has to **join** for it rather than read it. | FILE | AUDIT-SUBJECT-UNREADABLE |
| A5-2 | The rows are not the **32px** §9.4 specifies. The padding is right (phase 5's `density` prop); the height is blown out by A5-1's wrapped UUIDs. Fixing A5-1 fixes this; nothing else will.                               | —       | follows A5-1  |
| A5-3 | A5 renders the action as **bare coloured monospace** (`grant.revoked` in red). The build renders a filled `Badge` with a background. §9.4's amendment specifies the *tone map*, not the chrome, so the tone is right and the container is not what A5 draws. | FIX | 1656535 |
| A5-4 | The build shows ACTOR as `staff` **plus a raw UUID**; A5 shows the word alone.                                                                                                                                          | FIX     | 1656535 |
| A5-5 | A5 puts the row's disclosure chevron at the **left of the row** and expands the whole row. The build has a separate trailing `DETAILS` column.                                                                          | FIX     | 1827475 |
| A5-6 | A5's header carries the match count and the immutability statement (_"1,204 events match your filter. Append-only — events cannot be edited or removed."_). The build's description says something else, and the immutability line appears only inside an expanded row. **Applied in halves:** the immutability line is now in the page description; the count is not, because it is a `COUNT` over an append-only table the load avoids by design — amended into §9.4. | FIX | 1827475 |
| A5-7 | A5 has no separate search box — its filter bar is one row ending in `Filter`, `Reset`, `1,204 match`. The build has the filter bar **plus** a second search input on its own line below.                                | FIX     | 1827475 |
| A5-8 | A5 puts `Export filtered as CSV` in the page header as a secondary action; the build puts `Export CSV` inside the filter bar.                                                                                           | FIX     | 1656535 |
| A5-9 | A5 draws `Newer` (disabled) beside `Older`. Only `Older` exists — `AUDIT-NO-NEWER`, filed in phase 5.                                                                                                                   | AMEND   | AUDIT-NO-NEWER |

## A6 — Document editor (§9.5)

The rail phase 5 built (Who can see it / History / Take it down) is present and reads as A6 draws it.
The divergences are about what goes in it and what the page leads with.

| #    | What differs                                                                                                                                                                    | Verdict | Where it went |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A6-1 | **A6's take-down is `Unpublish document`** — _"removes the document from the portal immediately… the file and its audit trail are kept."_ The build's is **`Delete`** — _"deletes every stored file"_. These are different operations, and A6's is reversible. | FILE | DOC-TAKEDOWN-IS-DELETE |
| A6-2 | A6 leads with the **File panel** (current file, version, size, uploader, Download, and a dashed replacement dropzone). The build leads with the metadata form and puts an empty per-locale File panel at the bottom. | FIX | 1827475 |
| A6-3 | A6's page title is the document's **translated title** with a slug sub-line (`soc2-type-ii · nda tier · 2 groups · 148 downloads`). The build titles the page with the raw slug and has no sub-line. | FIX | 1656535 |
| A6-4 | **A6's "Who can see it" rail is editable** — Tier select, Groups chips with `+ Add`, Portal order. The build's rail is read-only prose and keeps those controls in the left-hand form. | FILE | REDESIGN-STRUCTURAL-GAPS |
| A6-5 | A6's Translations panel holds the locale tabs **inside** it, badges the incomplete locale (`2 fields missing`), and tints the untranslated pane amber with `Not translated — the portal falls back to English` in each empty field. The build renders bare `de empty` / `en empty` labels above an untinted panel. | FIX | 79c407f |
| A6-6 | A6's header is a `Published` pill and **one** filled `Save changes`. The build has the pill plus `Publish` (filled) and `Archive`. §11's one-primary rule holds either way.       | AMEND   | §9.5 |
| A6-7 | A6's History entries are compact sentences (`6 Sep 19:44 · file replaced, v4 — k.ito`). The build renders raw action badges with a timestamp beneath — the same problem as A5-1. **Still open, but no longer for want of a mechanism:** `AUDIT-SUBJECT-UNREADABLE` built the renderer, and this rail did not inherit it because every row here is about the *same document*, so the full sentence would repeat that word down the column. A6-7's own arrangement — actor last, subject dropped — is a second sentence shape to design, not a flag to set. | FILE | A6-7, reasoning in §9.4 |
| A6-8 | The take-down checkbox counts **grants** in A6 (_"2 active grants reference this document"_) and **people** in the build (_"one person loses access"_).                            | AMEND   | §9.5 |

## A7 — Branding (§9.6)

| #    | What differs                                                                                                                                                                                | Verdict | Where it went |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A7-1 | **The contrast readout has no verdict.** A7 draws a green badge `✓ 5.4:1 on white`; the build renders a plain grey sentence `Contrast against your surface colour: 17.18:1` — a number with no pass, no fail and no tone. §9.6 makes the readout "the only new mechanism" on this screen, so the number being toneless is a gap in the thing the section is about. | FIX | fab697d |
| A7-2 | A7 lays the screen out in **two columns**, with "What this affects" as a right-hand panel. The build is one narrow column with that panel below the fold.                                     | FIX     | 1827475 |
| A7-3 | A7 groups the fields into two named panels, **Identity** and **Portal appearance**. The build has one unnamed panel.                                                                          | FIX     | 1827475 |
| A7-4 | A7 pairs the swatch with a **hex text input** (`#1F7A5A`). The build has only a native colour input, so an operator cannot type or paste a brand hex.                                         | FIX     | 79c407f |
| A7-5 | A7's logo control is a preview tile plus a dashed `Replace logo · SVG or PNG, ≥ 104×52` dropzone. The build renders a bare `Choose File No file chosen`.                                      | FIX     | 1827475 |
| A7-6 | A7's "What this affects" is a four-item checklist with ✓/⊘ glyphs whose last item is a negative. The build has the same content as a prose paragraph. §9.6 specifies the copy, not the shape.  | FIX     | 79c407f |
| A7-7 | A7 measures **"on white"**; §9.6 amended this deliberately — the readout measures the operator's primary against their own **surface** colour, which is the pair a portal visitor resolves.    | AMEND   | §9.6 (phase 5) |
| A7-8 | A7 shows one accent colour; the build has three (primary, surface, text). CLAUDE.md records the three-hex model as deliberate.                                                                | AMEND   | §9.6 |
| A7-9 | A7 has `Portal domain` (with a Visit link) and `Requester contact`; the build has `Imprint`, `Privacy` and `Contact email`.                                                                   | AMEND   | §9.6 |

## A8 — API tokens (§9.7)

| #    | What differs                                                                                                                                                                            | Verdict | Where it went |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A8-1 | **Now captured** (`tokens-reveal.png`) — the harness mints inside each pass and photographs where the mint lands. The block is there and reads as A8's does, but it has **no `Copy` button**; A8 pairs the field with a filled Copy. A5's Copy JSON shows the pattern already exists. | FIX | 2b016ce |
| A8-2 | A8 has a **PREFIX** column (`tc_live_9fJ2…`) so an operator can tie a log line to a token. The build has none.                                                                            | FIX     | 2b016ce |
| A8-3 | The build carries seven columns to A8's six, adding `ASSERTABLE LABELS` and `CREATED`. Both are real features the figure predates.                                                        | AMEND   | §9.7 |
| A8-4 | Still unverified — the seed mints tokens but revokes none. Lower value than the grant equivalent, which A4-3 confirmed works.                                                              | —       | needs a fixture |
| A8-5 | A8's scope vocabulary (`audit:read`, `content:write`, `grants:read`) is illustrative; the real one is `activity:read`, `facts:write`.                                                     | AMEND   | §9.7 |
| A8-6 | A8's button is `New token`; the build's is `Create`.                                                                                                                                     | FIX     | 2b016ce |

## A9 — Narrow viewport (§7.4)

A9's caption states the breakpoint outright: _"**Unter 1024 px** wird aus der Seitenleiste ein Band:
alle 20 Einträge bleiben im DOM, das Band scrollt horizontal. Die Spalten „Firma" und „Erteilt"
wandern in die Detailansicht."_

**An earlier draft of this phase's Task 4 argued that §12's 900×900 could not see A9, and added a
720×900 viewport on that reasoning. It was wrong.** The arithmetic was right — the grants columns are
declared `hideBelow: 'md'` = 768px — but the conclusion was backwards: A9 sheds at **1024**, so
900×900 is the correct frame and the build is what disagrees.

| #    | What differs                                                                                                                                                                                              | Verdict | Where it went |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------- |
| A9-1 | **The shell reflows at `lg` (1024) and the grants columns shed at `md` (768) — 256px apart.** At 900px the capture shows the nav strip *and* `UNTERNEHMEN` and `ERTEILT` still in the table; A9 shows the strip with both gone. `hideBelow: 'md'` should be `hideBelow: 'lg'`. | FIX | 4782716 |
| A9-2 | The nav strip itself is correct: one set of markup, horizontally scrolling, all entries in the DOM, with the group label inline. §7.4's mechanism works.                                                     | ✓       | no action     |
| A9-3 | The build puts the **user block and Sign out between the nav strip and the content** at narrow width, consuming a row. A9 puts an avatar in the top bar instead.                                             | FIX     | 1827475 |
| A9-4 | German page title: A9 says `Zugriffsrechte`, the build says `Zugänge`. The descriptions differ too.                                                                                                          | FIX     | 1656535 |
| A9-5 | A9's German segments (`Aktiv · Läuft bald ab · Beendet`) corroborate A4-1 and supply the German strings that fix will need. A9 omits `Alle`; A4 includes `All`, and A4 is the wide frame and governs.        | —       | follows A4-1  |

## A10 — States sheet (§2.3, §9.9)

| #     | What differs                                                                                                                                                                                                                                                                                                                          | Verdict | Where it went |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
| A10-1 | **`TYPE-DESCRIPTION-WEIGHT` is confirmed exactly as phase 1 wrote it.** A10's ladder reads `28/600` title, `14.5/600` panel title, **`13.5/300` description**, `12.5/500` table cell, `10/500` micro-label. `--text-base` is `0.84375rem` = **13.5px**, so the description step *is* `text-base` and the console's descriptions sit one step low at `text-sm` (12.5px). The entry's blocker also stands: `--text-base--font-weight: 300` cannot return, because portal body copy reads `text-base`. The fix is `text-base font-light` **at `PageHeader` (`size="md"`) and `Panel`**, never at the token. | FIX | 4782716 |
| A10-2 | A10's status vocabulary includes `Withdrawn`, `Expired` and `On file`, which the build has no states for. `Withdrawn` is a deferred surface; the other two are unverified.                                                                                                                                                            | AMEND   | §9.9 |
| A10-3 | The sheet itself could not be captured (§9.9's 404 outside dev, and the harness runs the production build). Every primitive it draws appears on a real screen, so the pass is not blind — but the one place a drifted primitive would be visible at a glance is not photographable by this harness.                                     | —       | harness       |

## The other twenty-six screens

No figure covers these. What was looked for is breakage rather than divergence: a string escaping its
container, a table escaping its panel, a control overlapping its neighbour, an empty state where the
seed put a row.

| Screen | What is wrong | Verdict | Where it went |
| ------ | ------------- | ------- | ------------- |
| _(not yet swept — Task 3 Step 4 and Task 4 Step 3)_ | | | |

## What was fixed, and what was left

Of 36 rows verdicted FIX, **18 were applied** — the six where the build
contradicted a written section, plus the cheap figure-driven ones. The rest were
left deliberately, and they are the structural rebuilds: A7's two-column layout
and panel grouping, A6's editable visibility rail and panel order, A5's filter
bar and header, A2's and A1's per-row actions. Each is a screen rebuilt rather
than a defect repaired, and doing them here is how a sweep becomes a build
phase without anybody deciding to start one.

**One FIX was refused after being applied.** A4's segment *vocabulary* is the
figure's and now ships; its *default* is not. A4 highlights `Active` while
listing a revoked row and a blocked one under "6 of 142 shown" — 142 being its
own `All` count — so its row list is a sample, not evidence about what rests.
Phase 4's reason for `All` is explicit and still true, and `admin-access.spec.ts`
made the cost concrete the moment a just-revoked row vanished from the list it
was revoked on.
