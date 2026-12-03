# Portal design and theme — Design

**Date:** 2026-12-02
**Status:** Built 2026-12-03; amended as built (see §14).
**Author:** Moritz Friedrich (CISO, Matchory), with Claude
**Governing design:** `docs/superpowers/specs/2026-08-28-trust-center-design.md`
**Closes when built:** `PORTAL-DESIGN-PASS`, `PORTAL-TYPE-RESIDUE`, the remainder of
`NOTICE-GLYPH-COLLISION` (all in `docs/superpowers/backlog.md`).
**Reference figures:** `docs/design/portal/P1-home.png`, `P2-request.png`, `P3-confirm-email.png`,
`P4-your-documents.png`. They show the Matchory theme with sample content. Where a figure and this
text disagree, the text wins; where a figure and a real string disagree, the string wins and the
layout gives.

Section references of the form "§6.5" are to the governing design. "P1" and the like are the
figures above. Items marked **(call)** are decisions Claude made that Moritz has not explicitly
confirmed; everything else was decided in conversation.

---

## 1. Intent

The Trust Center is being asked for by customers more and more, and the people it is sent to are
security and procurement reviewers at large corporations. Today the public portal is the one
surface of the product that was never designed: a text header, a title and a grid of link cards.
The admin console was restructured in September but looks generic, and nothing in the product
carries Matchory's corporate identity.

This project makes the public portal something Matchory can send a large corporation to without
hesitation, and gives the product a theme mechanism strong enough to express an operator's real
corporate identity, with Matchory as the first theme.

It is the first of three pieces of work, in this order:

1. **This document:** design language, theme, and the whole public portal.
2. **Console guided flows:** the admin forms reworked for non-technical staff. Not designed here.
3. **Agreement already on file:** staff can record that a company has an NDA or contract in place,
   so its people are not asked to click-sign a second one (`INVITE-WAIVERS`). Not designed here.

## 2. Goals, non-goals, anti-goals

**Goals**

- A reviewer landing on the portal sees certification status, validity and proof on the first
  screen, and reaches any document in one more step.
- A visitor requesting restricted documents always knows what happens next and how long it takes.
- Every word a visitor reads is plain language. No internal term (`tier`, `request`, `nda`,
  `grant`, a slug) reaches the public pages.
- An operator's theme changes typeface, colours, corner style and logos, and the portal stays
  legible and accessible under any theme the settings screen accepts.
- Matchory's deployment is recognisably Matchory: Poppins, navy, teal, orange only on the main
  action.
- "Accessible" and "works under another theme" are tested claims, not intentions.

**Non-goals**

- The admin console's forms and flows (project 2). The console changes here only where the theme
  reaches it (§4.5) and where new settings need a field (§9).
- Any change to how access is decided, granted, expired, watermarked or audited. The one new
  delivery path, "Download all" (§6.9), reuses the existing per-document rules and audit events.
- "Agreement already on file" (project 3).
- A downloadable public pack, AI question answering, "continuously monitored" control badges, live
  uptime figures.

**Anti-goals** (the project has failed if any of these is true, even if everything works)

- The portal sets a cookie on a public route, loads anything from a third-party origin, or needs
  JavaScript to read content or request access.
- The page promises something the deployment cannot keep: a response time nobody configured, a
  "last reviewed" date nobody reviewed, a status the product does not know.
- A second operator's portal looks like Matchory's, or Matchory's brand assets are committed to
  this AGPL repository.
- A theme an operator can save produces unreadable text or an invisible focus ring.

## 3. Approaches considered

### 3.1 How the corporate identity gets in

1. **Bake Matchory in as the product's look.** Fastest, best fidelity. Every other operator's
   portal then looks like Matchory, and Matchory's assets land in an AGPL repo.
2. **A neutral product design language plus a real operator theme; Matchory is the first theme.**
   More work up front and the theme surface needs care. **Chosen**, because it is the only option
   where the product is impressive for any operator and Matchory's instance is recognisably
   Matchory, and because it forces the portal's design to hold under a theme other than Matchory's.
3. **Keep branding as it is and layer a Matchory-only stylesheet in the deployment.** Cheap, but
   the stylesheet is untested by the suite and breaks silently when markup changes.

### 3.2 What the front page is

- **A, "the register":** certification status with validity dates and links to proof on the first
  screen, the document list with access level one scroll below. Quiet and dense. **Chosen** (P1).
- **B, "the front door":** mirrors the marketing site, with a teal hero, floating proof cards, a
  navy band and an orange closing section. Rejected because a reviewer arrives with a checklist
  and B makes them click before they see evidence.

## 4. The theme

### 4.1 What an operator can set

The `branding` setting (`src/lib/server/content/branding.ts`) grows into the theme. Existing
stored values must keep parsing: every new field has a default, and `primaryColor` keeps its name
in storage.

| Field | Meaning | Default |
| --- | --- | --- |
| `organizationName` | unchanged | `Trust Center` |
| `primaryColor` | the **accent**: links, focus ring, active navigation, badges, tinted bands | product default (§5.2) |
| `actionColor` | background of the one main button per screen | `null`, meaning "same as accent" |
| `surfaceColor`, `inkColor` | unchanged: light-theme page ground and text | product default |
| `cornerStyle` | `crisp` (4px on cards, buttons, inputs) or `soft` (8px) | `soft` |
| `bodyWeight` | `light` (300) or `regular` (400) for body copy | `regular` |
| typeface files | up to five uploaded font files, one per weight 300/400/500/600/700 | none: the product typeface |
| logo | unchanged: shown on light grounds | none: organisation name as text |
| logo for dark grounds | shown in the navy footer and in dark mode | none: falls back as in §4.4 |
| `imprintUrl`, `privacyUrl`, `contactEmail` | unchanged | `null` |
| `securityContactEmail` | where to report a vulnerability | `null` |
| `vulnerabilityPolicyUrl` | https link to a disclosure policy | `null` |
| `statusPageUrl` | https link to the operator's status page | `null` |

`cornerStyle` and `bodyWeight` are enumerations on purpose. A free-form radius or weight is a way
to save a theme that breaks the layout.

### 4.2 Typeface files

- Accepted: `woff2`, `woff`, `ttf`, `otf`, each at most 1 MB **(call)**. Stored through the
  existing `StorageAdapter` under generated keys, like the logo.
- Served same-origin from `/api/branding/font/{weight}` with a long-lived immutable cache keyed by
  a content hash in the query string, so the CSP's `font-src 'self'` holds and no third-party
  request is made.
- `/branding.css` emits one `@font-face` per uploaded weight, with `font-display: swap`, and sets
  the portal's font family to the uploaded face followed by the product typeface and the system
  stack. A weight that was not uploaded falls back to the nearest uploaded weight by normal CSS
  matching; the 400 weight is required once any file is uploaded.
- The settings screen states that the operator must hold a licence for web use of the files.

### 4.3 Colour derivation

The existing mechanism stays: `brandingCss()` derives full light and dark accent ramps from the
one accent hex, normalised so accent text and the focus ring meet contrast for any input, and
emits them under `:root:root` overriding the `--ui-light-*` / `--ui-dark-*` ramps, never the
active alias.

New: an **action ramp**, derived the same way from `actionColor` (or from the accent when null):
`action`, `action-hover`, `action-ink`. Unlike the accent, the action colour is used only as a
button background, so it is **not** darkened to a luminance ceiling. Its ink is chosen instead:
whichever of the theme's ink colour and white gives the higher contrast against it, and the pair
must reach 4.5:1. If neither does, the settings screen refuses the colour and says why. This is
what lets Matchory's orange `#e89500` stay orange, with navy text on it.

**Surface and ink are validated too (call).** Panels are white in the light theme and the footer
is drawn in the ink colour (§6.1), so the light theme only works with a light ground and dark
text. The settings screen therefore refuses a surface with relative luminance below 0.85 and an
ink that does not reach 7:1 against both the surface and white, and says why. The check lives in
the settings action, not in the stored-value schema: a value saved before this change keeps
parsing and keeps rendering as it does today, and the settings screen shows the same message as a
warning until it is corrected. The neutral ramp (panel, lines, muted ink) stays the token
layer's and is not derived from the operator's colours.

The token layer gains `--ui-action`, `--ui-action-hover`, `--ui-action-ink` in both ramps, exposed
as `bg-action` and the like. `tests/unit/theme-tokens.test.ts` keeps forbidding `--tc-` in
`app.css`.

### 4.4 Dark mode

Unchanged in principle: the portal follows `prefers-color-scheme` only, the operator's surface and
ink define the light theme only, and dark grounds come from the token layer with the derived
accent and action ramps. The dark-ground logo is used on dark grounds when present. When it is
absent, the light-ground logo is shown on a light chip (panel-coloured, corner-styled, padded)
**(call)** so a dark wordmark never sits directly on a dark ground.

### 4.5 What the console takes from the theme

Accent ramp, action ramp and logo, and nothing else **(call)**. The console keeps the system
font stack it uses today, its own corner style and its own density: it is a work tool shared by
every operator, its screens were tuned to that stack, and whether it adopts the product typeface
is a decision for project 2, which re-tunes those screens anyway. "Product typeface" in this
document therefore means the portal's default face. The console's shipped green accent is
replaced by the product default accent (§5.2) when no theme is set.

### 4.6 The Matchory theme

Entered through the settings screen in Matchory's deployment. Not committed to this repository:
the logo files are brand assets, and the values are configuration.

| Field | Value |
| --- | --- |
| accent | `#1e8ea5` (the existing derivation darkens it for text to about `#166e81`, close to the brand's secondary-700; the luminance ceiling is **not** changed to hit that value exactly) |
| action | `#e89500`, ink resolves to navy |
| ink | `#00162e` |
| surface | `#ffffff` |
| corner style | `crisp` |
| body weight | `light` |
| typeface | Poppins 300, 400, 500, 600, 700 (SIL Open Font License) |
| logos | `logo-matchory-dark.svg` for light grounds, `logo-matchory-white.svg` for dark grounds, from the Matchory Design System |

## 5. The product's own design language

This is what an operator who sets nothing gets, and what the theme is layered on.

### 5.1 Type

- **Product typeface: Atkinson Hyperlegible Next**, self-hosted from an npm font package, SIL Open
  Font License **(call)**. It was drawn for legibility, which is the portal's whole pitch, and it
  is not the face every other tool ships with.
- Portal scale, scoped to `.portal-shell` so the console's scale is untouched: page title 34px/700,
  section heading 26px/700, group heading 17px/600, lead paragraph 16.5px, body 15px, small 13.5px,
  table header 12.5px/500. Line height 1.6 for body, 1.2 for headings. Body line length at most
  about 62 characters.
- Sentence case everywhere. No all-caps labels. Numbers in tables are tabular.

### 5.2 Colour

Product default accent: a deep teal-blue, `#1c6b80` **(call)**, replacing both the old default
`#171717` and the console's green. Semantic colours (ok, warn, danger) stay the token layer's and
are not themable. Status is never carried by colour alone: every status pill has a word.

### 5.3 Shape and elevation

- Corners follow `cornerStyle`. Pills are always fully round.
- A card on a light ground is a panel with a soft shadow (`0 4px 20px` at low alpha) and no
  border. In dark mode and in print the shadow is replaced by a 1px line.
- Sections alternate between the page ground and an accent-tinted band. Never two tinted bands in
  a row.
- Content width 1120px, 32px side padding, 4px spacing grid.

### 5.4 Motion

Colour transitions on buttons and links only, about 150ms. No entrance animation, no transforms on
hover. `prefers-reduced-motion` removes the transitions.

### 5.5 Words

| Internal | What a visitor reads (en) | (de) |
| --- | --- | --- |
| tier `public` | Public | Öffentlich |
| tier `request` | Reviewed by our team (on the list: "On request") | Auf Anfrage |
| tier `nda` | Needs a signed NDA (on the list: "After NDA") | Nach NDA |
| grant | your access | Ihr Zugang |
| requester | you | Sie |
| FAQ / answers | Questions | Fragen |
| controls | Security controls | Sicherheitsmaßnahmen |
| control `implemented` | In place | Umgesetzt |
| control `in_progress` | In progress | In Umsetzung |
| control `planned` | Planned | Geplant |
| control `not_applicable` | not shown on the portal, and not counted in "{n} of {m} in place" **(call)** | |

German addresses the visitor as "Sie". A button says what happens ("Send request", "Download
PDF"), and the confirmation uses the same verb. An error says what went wrong and what to do. No
exclamation marks, no emoji.

## 6. The portal, page by page

Every page keeps: no cookie on public routes, cacheable responses, locale-prefixed URLs built with
`localizePath()`, the fallback-language notice, the existing `data-testid` contracts unless a
section below says otherwise, and full function without JavaScript.

### 6.1 Shell

- **Header:** logo (or organisation name), the words "Trust Center", section navigation, language
  switch, and the main button "Request access". The current page is marked in the navigation.
  Below 900px the navigation wraps under the logo; no hamburger menu **(call)**.
- **Navigation entries:** Overview, Documents, Security controls, Subprocessors, Questions,
  Updates. **A section with no published content is omitted** from the navigation, the home page
  and the sitemap, and its URL answers 404. "Subscribe" leaves the navigation; it is reached from
  the home page, the updates page and the footer.
- **Footer:** in the light theme its ground is the theme's ink colour (navy for Matchory) with
  white text, which §4.3's validation keeps legible; in dark mode it is the muted panel **(call)**.
  Dark-ground logo, imprint, privacy, security contact and status page when set, "Subscribe to
  updates". **The "Admin" and "Sign in" links are removed from the public footer.** Staff go to
  `/admin`, and an anonymous request to `/admin` now redirects to `/auth/login` instead of to `/`
  **(call:** the footer advertised the console to every visitor until now, so this reveals nothing
  new, and without it staff would need to know the login URL by heart). The four test references
  that click those links navigate instead.
- **Print:** a print stylesheet hides navigation, search, buttons and the footer links, replaces
  shadows with 1px lines, prints link targets for document links, and starts each top-level
  section without splitting a table row.

### 6.2 Home (P1)

Top to bottom:

1. **Title and lead.** Title "How {organisation} protects your data" **(call:** the figure's
   "supplier data" is Matchory-specific; the product string is generic and operators cannot edit
   it in this project). Lead paragraph as in P1.
2. **Search field** (§6.8) and a text link "How restricted documents work" to the request page.
   The figure's "Download the public pack" button is not built.
3. **"Where we stand today" panel**, beside the title on wide screens. Rows, in this order:
   - each published certification: framework, issuer and validity sentence, status pill (Current,
     Expiring soon, Expired), link to the certificate file when one is attached;
   - each **posture statement** (§7.1) in the operator's order;
   - a "Service status" row linking to `statusPageUrl` when set.
   The footer line reads "Last updated {date}", the date of the most recent published change to
   any portal content. It replaces the figure's "Last reviewed by …", which nothing records.
   If there are no rows at all the panel is omitted and the title spans the width.
4. **Documents band.** The first five published documents in portal order with name, one-line
   summary, access pill, updated date and an action ("Download PDF" for public, "Request access"
   otherwise, linking to the request page with that document preselected). "All {n} documents"
   links to the documents page.
5. **Security controls and recent changes**, side by side. Controls: one row per control group
   with its description and "{n} in place". Recent changes: the three latest updates as a dated
   list, then an inline subscribe form: an email field and a button posting to the existing
   subscribe action with every update kind preselected as hidden fields **(call)**. The line above
   it says the visitor will be told about every change and can narrow that later. It is a plain
   native POST to another route, so success and failure both render on the subscribe page.

### 6.3 Documents

The register table from P1 for every published document, grouped by category with the category as
a group heading. Columns: document (name and summary), access, validity status where a file has
validity dates, updated, action. A filter row of three toggles (Public, On request, After NDA)
implemented as links with a query parameter, so it works without JavaScript and stays cacheable.

### 6.4 Security controls

Groups as sections; each control is a row with its title, plain-language description, status pill
and, when the control links to a document, a link to it. A summary line per group: "{n} of {m} in
place". No "monitored" wording anywhere.

### 6.5 Subprocessors

A table: name, what they do for the operator, data involved, location. Above it, a sentence on how
changes are announced and a link to subscribe. Which columns exist follows the current data model;
no new subprocessor fields are added here.

### 6.6 Questions

Public answers grouped by topic, each question a disclosure (`<details>`) so the page is scannable
and printable (print expands all). Search (§6.8) sits at the top.

### 6.7 Updates and subscribe

Updates: a dated list, newest first, each entry tagged with its kind in words (Document,
Subprocessor, Certification, Advisory). Subscribe, confirm and manage pages adopt the form styling
of §6.9 with one-sentence explanations of what the visitor will receive and how to stop.

### 6.8 Search

- A GET form to `/{locale}/search?q=…`. Server-rendered results page, `noindex`, no cookie.
- Searches published, public content only: documents of every tier by name and summary (a
  restricted document's existence and summary are already public on the documents page),
  controls, public answers, subprocessors, updates. Content in the visitor's locale, with the
  existing fallback rule.
- Results grouped by kind, each linking to its place on the portal. An empty result says so and
  offers the documents page and the security contact.
- Matching is Postgres full-text search with a prefix match on the last word **(call)**; ranking
  beyond that is the builder's.
- Rate-limited through the existing Postgres limiter, keyed on the client address.
- Pressing "/" focuses the search field when JavaScript is available.

### 6.9 Requesting restricted documents (P2, P3, P4)

**Ask (P2).** One page, two field groups.

- *What do you need?* One checkbox per requestable document, showing name, summary and its access
  pill, plus "Everything available to my company". The page submits `documentIds` for the named
  documents and the blanket tiers for "everything", both of which `submitRequest` already accepts.
  The raw tier checkboxes are removed. A document preselected by a link from the documents page
  arrives checked.
- *Who is asking?* Work email, full name, company, and an optional purpose with an example.
  When the operator has switched on "Tell visitors that personal email addresses are not
  accepted" (§9), the email hint says so.
- *What happens next* panel: four numbered steps (send, confirm email, review, download). The
  durations in it come from real values: the magic-link lifetime, the default access length, and
  the response time. **The review step shows a time only when the operator has set one** (§9);
  otherwise it reads "We review your request" with no promise.
- "Already asked, or lost your link?" opens the existing resume form.
- The response stays byte-identical whether or not the email is known (§9 of the governing
  design).

**Confirm email (P3).** States the address, the link lifetime, and what to do when nothing
arrives. The steps panel carries over with step one done. The wording "If {address} can receive
mail" is deliberate: the page must not confirm whether the address is known.

**Your documents (P4).** The gated `/access` page.

- Title, who the access was shared with, and the date it ends.
- If an agreement is outstanding, one notice first with the main button "Read and sign".
- The register table: ready documents with "Download PDF"; documents waiting on the agreement stay
  listed with "Waiting for your NDA".
- **"Download all"**: one zip of every ready document, each watermarked exactly as a single
  download would be, with one audit event per document, served through the existing mediated
  delivery path under `/{locale}/access/…`. Shown when two or more documents are ready.
- A closing line on watermarking and a link to request more.

**Agreement pages.** The agreement text in a readable measure, the same steps panel, the typed
name field and the main button "Accept and sign". Behaviour is unchanged.

**Failure states (call).** No outcome is split and no loader learns anything new; this project
only gives the existing outcomes a designed page.

- The verify page keeps its single failure outcome for expired, used, unknown and throttled
  links, deliberately indistinguishable. It reads "This link no longer works", says links work
  once and for a limited time, and offers "Email me a new link".
- A signed-in visitor with nothing to download (still waiting, declined, or access ended) sees one
  `/access` state that does not say which: "Nothing is shared with you right now", that requests
  are answered by email, and links to request documents and to the contact address. Telling a
  visitor on screen that a rule declined them the moment they confirm their email would be a
  change to the access flow, which is out of scope.
- The form-level throttle messages keep their existing test ids and get the same styling.

### 6.10 Security contact

- When `securityContactEmail` is set: a "Report a vulnerability" entry in the footer and on the
  search empty state, linking to `vulnerabilityPolicyUrl` when set, otherwise a `mailto:`.
- `/.well-known/security.txt` is served when `securityContactEmail` is set, with `Contact`,
  `Policy` (when set), `Preferred-Languages` from the enabled locales, `Canonical`, and an
  `Expires` one year after the branding setting was last saved **(call)**. The settings screen
  shows that date so an operator knows when to re-save. Without a contact the route answers 404.

## 7. New content

### 7.1 Posture statements

A small translatable content type for the rows of the "Where we stand today" panel that are not
certifications (P1: "Hosting", "Penetration test").

- Fields: a label and a one-sentence statement (both translatable), an optional link target
  (a published document, a portal section, or an external https URL), a status of none, `current`
  or `on request`, a draft/published state and an order.
- At most six are shown **(call)**.
- Edited in the console as an ordinary translatable content type through `saveMetaAction` /
  `saveTranslationAction`, with audit actions named by the existing convention. It gets a plain
  list and editor now; its guided treatment belongs to project 2.

Nothing else in the data model changes.

## 8. Accessibility

Target: WCAG 2.2 AA on every portal page, in both colour schemes, under both test themes (§10).

- One `h1` per page, headings in order, landmarks for header, navigation, main and footer, a skip
  link, table headers with scope, form fields with visible labels and errors tied to their field.
- Focus is always visible (the existing ring, drawn in the derived accent). Touch targets at least
  24px.
- Field validation uses a mark distinct from the warning triangle, which closes
  `NOTICE-GLYPH-COLLISION`.
- Nothing is conveyed by colour alone.

## 9. Settings the console gains

Fields only; the console's own redesign is project 2. Each field carries a one-sentence
explanation of what a visitor will see.

- **Branding:** action colour, corner style, body weight, typeface files, dark-ground logo,
  security contact, vulnerability policy link, status page link. A live contrast check refuses a
  colour that cannot meet 4.5:1 (§4.3). A preview link opens the portal.
- **Access:** "Typical response time" as a choice of none, one, two, three or five working days
  **(call)**; and "Tell visitors that personal email addresses are not accepted".

Changes are audited as the branding and access settings already are.

## 10. Testing

The existing suites stay green; contracts that change are named in §6.1 and §6.9.

- **Unit:** the action ramp and ink choice for a spread of colours including white, black and
  mid-tones; `@font-face` output; stored branding from before this change still parses; the
  plain-word mapping covers every tier and control status in both locales.
- **Integration:** search returns only published content, respects locale and fallback, and never
  returns internal answers or drafts; "Download all" writes one audit event per document and
  refuses anything a single download would refuse; `security.txt` content; empty sections 404.
- **End to end:** every portal page and every state of the request flow, in en and de; the home
  page with no content at all, and with everything populated; the existing "no public route sets a
  cookie" and CSP assertions extended to the new routes (search, fonts, `security.txt`).
- **Accessibility:** `@axe-core/playwright` on every portal page in light and dark, failing the
  build on any violation.
- **Two themes:** the suite runs the visual and accessibility passes under the product default and
  under a deliberately different fixture theme (a serif typeface, a bright action colour, `soft`
  corners, a dark-ground logo). Matchory's assets are not in the fixtures.
- **Screenshots:** `tests/e2e/shots.spec.ts` gains the portal pages at 1440 and 390 wide, both
  locales, both schemes, for review against P1–P4.

## 11. Constraints inherited from the codebase

All of `CLAUDE.md` applies. The ones this work is most likely to trip over:

- `/branding.css` loads before `app.css`, so overrides are emitted under `:root:root`.
- Override the `--ui-light-*` / `--ui-dark-*` ramps, never the active alias.
- No `--tc-` in `app.css`.
- Portal hrefs go through `localizePath()`; UI strings live in `messages/{locale}.json` for every
  enabled locale.
- Migrations are read before commit and must work on a fresh database.
- A cross-route form is a plain native POST.
- New audit events keep requester personal data out of `meta` and `subject_id`.

## 12. Left to the builder

- Component boundaries, and whether the portal's register table shares code with the console's
  `DataTable`.
- Exact spacing, the dark-mode values of the new tokens, and the 390px layouts, guided by §5 and
  the figures.
- German copy beyond the vocabulary in §5.5, in the same voice.
- The zip library, the full-text configuration per locale, and cache headers for fonts and search.
- How the work is phased. A sensible order is theme and tokens, shell and home, the content
  pages, the request flow, then search and the hygiene items; the builder may choose another.

## 13. Follow-ups this document creates

- `INVITE-WAIVERS` becomes project 3, "agreement already on file".
- An operator-editable home page title and lead (§6.2).
- A downloadable public pack.

## 14. Amendments made while building

Each line is a ruling recorded in the build's ledger that changed what a section above says. The
sections themselves are left as approved; this list is the record of where the build differs and
why.

- **§4.3, accent surface.** Said the existing derivation produces the accent ramps, which tinted the
  bands by blending the already-darkened accent toward white. Built: the accent surface is a grey at
  luminance 0.87 plus half the brand colour's offset from grey (`#1c6b80` gives `#e9f1f5`). Why:
  blending toward white collapses onto the brand-to-white line and came out grey, so the tinted bands
  lost the brand's hue; contrast is measured by luminance, so every guarantee still holds.
- **§4.5, what the console takes from the theme.** Said the console takes the accent ramp, the
  action ramp and the logo, and that the product default accent replaces its green. Built: the
  console takes the logo and the organisation name only, and its colours are the product's own.
  Why: the existing boundary that branding does not restyle the console was kept: `/branding.css` is
  linked only from the portal layout, the settings page tells operators "Not this console", and
  `admin-branding.spec.ts` pins that sentence. Whether the console adopts theme colours is left to
  the console project (`CONSOLE-GUIDED-FLOWS`).
- **§6.1, header.** Said the header carries the main button "Request access". Built: the button is
  omitted on the request page itself. Why: there it links to the page the visitor is already on.
- **§6.2, title.** Said "How {organisation} protects your data". Built: "How we protect your data"
  while the organisation name is the default. Why: the default name is "Trust Center", and "How Trust
  Center protects your data" reads as a broken sentence.
- **§6.2, control groups.** Said "{n} in place". Built: "{n} of {m} in place", as §6.4 already says.
  Why: a bare count read as a failure at 0, and gave no scale.
- **§6.8 and §6.10, search's empty state.** Said it offers the security contact ("Report a
  vulnerability"). Built: it offers the documents page and the general contact email. Why: the
  security contact is for vulnerability reports, not for a visitor who could not find something.
- **§6.9, confirm email.** P3's "Nothing arrived?" list offered "Email me a new link" through the
  resume form. Built: the item says to send the request again, and the resume link and form say they
  are for people who have confirmed an address before. Why: the resume form only works for a
  previously confirmed address, so for a first request the offer was false.
- **§6.9, the steps panel's last step.** Said the durations come from the default access length.
  Built: "Access usually lasts {n} days". Why: staff can set another term on any decision.
- **§6.9, agreement pages.** Said they carry "the same steps panel". Built: no steps panel. Why: the
  request flow's steps describe sending and confirming a request, which are not true statements on an
  agreement page.
