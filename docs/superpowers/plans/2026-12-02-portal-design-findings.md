# Portal design and theme — what the screenshot pass found

The comparison Task 16 of `docs/superpowers/plans/2026-12-02-portal-design-and-theme.md` schedules.
Captures under `screenshots/portal/sweep/{theme}-{scheme}-{width}-{locale}/{state}.png` (git-ignored),
produced by `tests/e2e/portal-shots.serial.spec.ts` with `SHOTS=1`; figures under
`docs/design/portal/`.

Every row is a difference between a figure and the screen that shipped, or a defect found while
skimming the captures no figure covers. The spec settles ties in advance: _"Where a figure and this
text disagree, the text wins; where a figure and a real string disagree, the string wins and the
layout gives."_ The **Verdict** column says which way each row went:

- **FIX**: the screen fails something the spec or a ledger ruling states, and markup, a token or
  copy repairs it. Done in this task.
- **FILE**: the repair needs a mechanism, a migration, a route or a decision the spec does not
  contain. It becomes a backlog entry, named in the last column.
- **AMEND**: the figure and the shipped screen differ and the shipped screen is right. The last
  column names the ruling (in the plan's ledger, `.superpowers/sdd/…/progress.md`, summarised in
  spec §14) or the reason.

## How to read this document

**The figures and the build agree on structure almost everywhere.** P1 to P4 were drawn before the
copy was checked against what every deployment can keep, and most of the distance below is that
check: sentences the figures carry that are false on some deployment (a reminder nobody sends, a
response time nobody configured, a sender address on a deployment with no mail server) were
dropped by rulings during Tasks 9 to 13. Those are AMEND on sight. Re-opening one is re-litigating
a decision about truthfulness, which is not what a screenshot pass is for.

The figures also show the **Matchory theme** (Poppins, orange action, navy footer). The comparison
is against the **product default** theme, as the brief asks, so colour, typeface and corner
differences that come from the theme are recorded once (P1-1) and not per figure.

The skim found three things no figure would show: what a mistyped URL renders (now fixed), how
much of a phone's first screen the header takes, and the dark-mode accent's hue.

## Coverage

480 captures: 30 states × 2 widths (1440×900, 390×844) × 2 locales × 2 schemes × 2 themes. The seed
is the e2e portal seed (three documents across three tiers, two certifications, three posture
statements, two control groups, three subprocessors with one former, four public answers, four
updates) plus a signed-in requester with two ready documents and one waiting on an agreement, and
one with nothing.

| Figure | Compared with | Note |
| ------ | ------------- | ---- |
| P1 | `default-light-1440-en/home.png` | Compared. |
| P2 | `default-light-1440-en/request.png` | Compared, arriving with a document preselected as P2 draws. |
| P3 | `default-light-1440-en/request-submitted.png` | Compared. |
| P4 | `default-light-1440-en/access.png` | Compared. |
| — | every other capture | Skimmed for clipped text, misalignment, inconsistent headings, dark-mode contrast, a broken fixture-theme page, German overflow or untranslated English. German 390 and dark 1440 were read page by page; the rest at contact-sheet scale. |

Accessibility and overflow are not judged by eye here: `portal-a11y.serial.spec.ts` (128 axe cases)
and `portal-overflow.serial.spec.ts` (34 routes at 390 and 320) cover them, and both are green.

---

## P1 — Home

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |
| P1-1 | Teal action button, Atkinson Hyperlegible Next, soft corners, near-black footer; P1 draws orange, Poppins, crisp corners, navy. | AMEND | Theme, not layout: P1 is the Matchory theme (spec §4.6), the capture is the product default (§5). The fixture-theme captures show the same layout carrying another operator's colours and face. |
| P1-2 | Title "How we protect your data"; P1 "How Matchory protects your supplier data". | AMEND | Ruling, Task 9: without an organisation name the title reads "we"; "supplier data" is Matchory's wording (spec §6.2). Under the fixture theme it reads "How Nordwind Logistik protects your data". |
| P1-3 | No "Download the public pack" button. | AMEND | Spec §6.2: not built. Filed as a follow-up (spec §13). |
| P1-4 | The search field has a visible label above it and a "Search" button beside it; P1 draws a placeholder and no button. | AMEND | Spec §8: fields have visible labels. The button is what submits without script on every browser and names the action. |
| P1-5 | Panel footer "Last updated {date}"; P1 "Last reviewed by Matchory's security team on …". | AMEND | Spec §6.2: nothing records a review. |
| P1-6 | Language switch "Deutsch / English"; P1 "EN / DE". | AMEND | Each language named in itself is what a visitor who cannot read the current one recognises. |
| P1-6a | Checking P1-6 found the names carried `hreflang` but no `lang`, so a screen reader on an English page says "Deutsch" with English pronunciation (WCAG 3.1.2, language of parts; axe does not test it). | FIX | `LocaleSwitcher.svelte`, same commit as this document, pinned in `portal-shell.serial.spec.ts`. |
| P1-7 | Documents band lead ends "…we will email you a link."; P1 adds "usually within one working day". | AMEND | Spec §6.9: a response time is shown only when the operator sets one; the seed sets none. |
| P1-8 | Dates "Dec 3, 2026"; P1 "14 Mar 2026". | AMEND | Ruling, Task 9: `formatDay` is the portal date format. |
| P1-9 | Control groups read "1 of 2 in place"; P1 "11 in place". | AMEND | Ruling, Task 9: "{n} in place" read as failure at 0. |
| P1-10 | Control groups carry no icon; P1 draws one per group. | AMEND | Spec §6.2 names the row's contents without an icon, and §7 adds no icon field ("Nothing else in the data model changes"). |
| P1-11 | The inline subscribe form has a visible "Email address" label and the sentence about what is sent; P1 has a placeholder. | AMEND | Spec §6.2 (the line above it) and §8 (visible labels). |
| P1-12 | Header has no logo, only "Trust Center" once. | AMEND | Default branding has no logo and the default name equals the product words, so they are shown once (Task 7). |
| P1-13 | "Search the trust center" in lower case while the header, the footer and German say "Trust Center"; the empty-portal sentence had the same. | FIX | Copy, `portal_search_label` and `portal_no_sections`, same commit as this document. |
| P1-14 | Zeros are slashed in dates and in "27001". | AMEND | A trait of the product typeface (spec §5.1); listed for the owner in `PORTAL-DECISIONS-TO-CONFIRM`. |

## P2 — Request

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |
| P2-1 | No "Request access" button in the header on the request page. | AMEND | Ruling, Task 12: it would link to the page the visitor is on. |
| P2-2 | Lead "…we email you a link to confirm your address"; P2 "…You do this once." | AMEND | Rulings, Task 12: every sentence must be true for every outcome of the access flow. |
| P2-3 | Step 3 "We review your request" with no detail line; P2 "Usually within one working day. Known customers are approved straight away." | AMEND | Spec §6.9 and the Task 12 ruling: no time without a configured response time, and "approved straight away" is not true for every rule. |
| P2-4 | Step 4 "Access usually lasts 90 days"; P2 "Access lasts 90 days". | AMEND | Ruling, Task 12: staff can set another term. |
| P2-5 | "Confirmed your address before, or lost your link?"; P2 "Already asked, or lost your link?" | AMEND | Ruling, Task 12: the resume form only works for a previously confirmed address. |
| P2-6 | The resume form is a section at the foot of the page that the link jumps to; P2 implies a link that opens it. | AMEND | Works without script (spec §6 preamble); the link is an in-page anchor. |
| P2-7 | A sentence under the choices explains "Needs a signed NDA"; P2 has none. | AMEND | Shown only when an NDA document is offered; it says what happens after the request, which P2 leaves to the pill. |
| P2-8 | The purpose example is a hint under the field; P2 puts it in the field as a placeholder, and adds "A sentence here usually gets you a faster answer." | AMEND | A placeholder disappears on typing and is not a label (spec §8); the second sentence was dropped in the Task 12 review as a promise. |
| P2-9 | Privacy line "We process these details to handle your request."; P2 "By sending you agree…" with a link. | AMEND | Not a consent claim; the link appears when the operator sets a privacy URL (the seed sets none). |
| P2-10 | Field label "Work email address"; P2 "Work email". | AMEND | The existing message, shared with the resume form. |

## P3 — Confirm email

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |
| P3-1 | Step 1 is a check mark on green; P3 a "1" on green. | AMEND | Status is not carried by colour alone (spec §5.2). |
| P3-2 | "Look in your spam or quarantine folder." without "The sender is trust@…". | AMEND | Ruling, Task 12: the sender is shown only when outgoing mail is configured; the e2e server has none. |
| P3-3 | No "Still nothing after five minutes? Email me a new link"; the second item reads "…or send your request again". | AMEND | Ruling, Task 12: the resume form cannot help an address that never confirmed. |

## P4 — Your documents

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |
| P4-1 | Lead ends at the date; P4 adds "we will remind you a week before". | AMEND | Ruling, Task 13: not true on every deployment. |
| P4-2 | Notice reads "Read the agreement and accept it online."; P4 adds "It takes about three minutes and you get a copy by email." | AMEND | Ruling, Task 13: neither claim holds everywhere. |
| P4-3 | "Download all" with "2 documents, one ZIP file" above the register. | AMEND | Spec §6.9 adds it; P4 predates it. |
| P4-4 | The notice's rule is teal on a warm ground in the default theme; P4's is orange on the same ground. | AMEND | Ruling, Task 13: the rule is drawn in the action colour, which is the accent in the default theme and orange in Matchory's. |
| P4-5 | Header wraps the signed-in address and "Sign out" onto a second line. | AMEND | So does P4. The fixture address is long; a realistic one wraps the same way at 1440 because the navigation takes the first line. |

## The other states

| # | What is wrong | Verdict | Where it went |
| - | ------------- | ------- | ------------- |
| S-1 | **A URL no route matches** (`/en/no-such-page`) renders SvelteKit's bare default: "404" and "Not Found", no header, no navigation, no styling, outside the portal layout. The portal's own error page is reached only by a route that throws, such as an empty section. A visitor following a stale or mistyped link is dropped out of the portal. Found by the accessibility matrix, whose "not found" row now reaches the portal page through an empty section instead. | FIX | Root `src/routes/+error.svelte`, in `feat(portal): a designed page for an address that matches nothing`; the review ruled it a fix rather than a filing. |
| S-2 | In dark mode the accent and the action button read as a grey blue rather than the brand's teal (default theme; the fixture's purple keeps more hue). Contrast passes everywhere; the hue is what is lost by the dark ramp's lightening. | FILE | `PORTAL-DARK-ACCENT-HUE` |
| S-3 | At 390px the header takes three to four rows (name, two rows of navigation, language and button), about 180px in English and 250px on the gated pages, before the page's title. | FILE | `PORTAL-NARROW-HEADER-HEIGHT` |
| S-4 | A published document in a category with no name in any locale is omitted from the documents page, the home count and search, but offered on the request page (without its summary). The request page does this deliberately (its load says so); the pages disagreeing is the finding. Seen because the access seed creates such a category. | FILE | `PORTAL-UNNAMED-CATEGORY` |
| S-5 | The capture harness photographed some states part-way down the page after a resize, so the 390 captures of the search and subscribe states started below the header. | FIX | Harness only (`scrollTo(0, 0)` before each capture), same commit. |
| S-6 | The fixture theme's logos are small at the 20px header height; the wordmark is legible but slight. | AMEND | Fixture asset proportions, not the product: the height is the spec's and an operator's logo fills it. |
| S-7 | The table header ground is the token layer's cool grey under the fixture theme's warm surface. | AMEND | Spec §4.3: the neutral ramp is the token layer's and is not derived from the operator's colours. |
| S-8 | German: no string reads as untranslated English and none overflows at 390 or 320 (the overflow spec asserts it); long compounds ("Unterauftragsverarbeiter", "Sicherheitsmaßnahmen") wrap the navigation onto a second row. | ✓ | no action |
| S-9 | Dark mode: no unreadable pair found by eye, consistent with 0 axe contrast violations in 64 dark cases. | ✓ | no action |

## What was fixed, and what was left

Three FIX rows were applied in the commit that adds this document: the product name's case in two
portal strings (P1-13), `lang` on the language names (P1-6a) and the harness's scroll position
(S-5). A fourth, S-1, was first filed and then ruled a fix in review: a root `+error.svelte` now
answers an address no route matches, in its own commit. Every other difference from the figures is
a recorded ruling or a spec section. Three rows are filed (S-2 to S-4), each a decision or a
mechanism rather than a repair: a change to the dark ramp's derivation, a narrow-header pattern the
spec ruled out (no menu button, §6.1), and which of two pages is right about an unnamed category.

The print check (Task 16, Part A) is recorded here because it is a capture too: the home and
documents pages printed to A4 with thirty extra documents split no row and strand no heading; it
needed three rules (a scroll wrapper visible on paper, a table header kept with its first row, a
printed link target that wraps).
