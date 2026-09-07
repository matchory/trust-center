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

**Every item was verified against the code on 2026-09-06** rather than transcribed. Fifteen
inherited items had already shipped and are recorded under *Closed* rather than deleted, so the next
reader can see what was checked. Two that a first pass called closed were not — see `SMTP-ATTACH`
and `RETURN-VISIT`.

Items leave *Open* by being done, or by being written into a spec or plan that owns them.

---

## Open

### Correctness and exposure

**`META-EDITORS` — the audit `meta` guard protects nothing across nine content editors.**
From D2. `tests/unit/audit-meta-keys.test.ts` resolves
`saveMetaAction`'s generic `meta` to an `APPROVED_UNRESOLVED` entry that blanket-approves whatever
the nine editors' Zod schemas contain, with no key-level coverage. Adding a field to any of those
schemas publishes it to every `activity:read` consumer and the test stays green — proven, not
supposed. Closing it means statically resolving arbitrary Zod schemas at test time. The guard's own
comment now says all of this; the exposure is visible rather than covered.

**`META-NOTE` — `ruleSchema.note` publishes 500 characters of operator free text.**
From D2, §5.2. It reaches `audit_event.meta` through both `access_rule.created`'s spread and the
`[id]` route's delete event, and `activity:read` serves it verbatim. Not personal data by the
CLAUDE.md invariant, but it is the one `meta` field an operator can type anything into.

**`META-FREEZE` — freezing `meta` per action name.** Spec `2026-09-05-inbound-api-design.md` §12.4
defers it; the AST guard above is the interim measure. This is the real fix for both items above.

**`TIER-WIDEN` — retracting a label can still widen tiers.** Spec §6.5, D2 §5.3. A filtered narrow
`auto_approve` (tiers `[]`) falls through to a lower-priority broad one (tiers `['request']`), so the
retraction grants a blanket the assertion did not. Ordering actions does not order tier sets — that
is a partial order, and degrading on it changes behaviour §6.1 endorses. Bounded by §10.1's
`blanketNeedsAHuman`, which still sends any agreement-gated blanket to a person.

**`NO-STORE-4XX` — `Cache-Control: no-store` never reaches a response built by `error()`.**
D1 and D2 both. Spec §2's sentence and `API_HEADERS`' docstring were softened to match; the codes
involved (400/401/403/422/429) are not heuristically cacheable, so this is tidiness rather than a
leak. Fixing it means a `handleError`-adjacent hook that stamps the header on thrown responses.

**`FONT-COVERAGE` — a name outside the loaded font's coverage fails the download outright.**
From 3c, unchanged through 3d. `stampPdf` throws rather than degrading; spec §6.4 asks for degrading
*visibly in the rendering*, which neither the old nor the current implementation does. `NDA_FONT_DIR`
is the operator answer and is documented. A CJK or emoji name currently breaks a gated download.

**`RATE-GUESS` — the inbound API's 120 requests/minute/token was chosen without measurement.**
D1 §5.2. No load test, no consumer, no observed polling rate informed it, and there is no environment
variable — changing it is a code change and a release.

**`RATE-PREAUTH` — an unauthenticated `/api/v1` caller consumes no rate-limit slot.**
From the 2026-09-06 review. Every other public surface — `request`, `subscribe`, `access/verify`,
`access/agreements/[templateId]`, `access/records/[acceptanceId]`, `delivery/serve` — takes an
IP-keyed slot before doing any work; `requireToken` resolves the credential first, so a caller whose
credential resolves to nothing is throttled by nothing. **Open deliberately, and the reasons are the
item**: closing it would be a decision against two arguments, not a repair.

1. **An IP-keyed limiter buys less here than on the other surfaces.** A malformed credential costs
   nothing (`parseToken` returns before the query) and an unknown one costs a single indexed lookup
   on `api_token.lookup` plus a SHA-256 — the digest is a plain hash, not a KDF, so there is no
   computational amplification to bound. `consumeRateLimit` is itself an upsert on one row per key,
   so a pre-auth limiter adds a *write* to bound a *read* of the same order, and a flood from one
   source serialises on that row either way. This is a proxy/WAF concern before it is an application
   one.
2. **And IP-keying this surface carries an availability hazard the others do not.** `ADDRESS_HEADER`
   is optional and unset by default (`docs/self-hosting.md` §8), so a deployment behind a proxy
   without it reports the proxy's address for every caller — putting every machine integration into
   one bucket. At 5/hour on the request form that throttles a rare human action; on an API at
   120/min it would throttle a customer's whole integration estate together.

The third part of this finding **is fixed** (2026-09-06): the slot was also consumed after the
capability check, so a valid token hammering a route outside its capabilities was throttled by
nothing at all. `consumeRateLimit` now runs immediately after `resolveToken`, which redefines the
published budget from *accepted* to *authenticated* calls — spec §3.6 amended to say so, and
`tests/integration/api-guard.test.ts` pins the order.

### Product gaps

**`INVITE` — invite-driven requests are modelled but unreachable.** Open since Phase 2.
`access_request.source` admits `'invite'` and `access_grant.request_id` is nullable for a
staff-initiated grant, but nothing writes either and there is no admin surface. Spec §9.4's "bulk
invitation covers the reverse direction" is schema only.

**`RETURN-VISIT` — a returning requester whose session lapsed has no self-service way back in.**
Open since Phase 2. `sign_in` magic links work and the staff decision route mints them, but the
`/access` subtree redirects a lapsed requester to `/request`, where filing a fresh request is the only
offer. Spec §9.9 describes the behaviour and half of it exists. **Verified still open on 2026-09-06** —
the only `sign_in` link in the portal is the *staff* one in the layout.

**`PAGE-COUNT` — `document_file.page_count` is never stored.** Open since 3c. `assertPdfPages` reads
the count to enforce the cap and discards it.

**`SUBSCRIBE-INDEX` — whether `/subscribe` should be indexable is undecided.** Phase 4 §2.3. It is a
`PORTAL_SECTIONS` entry, so every indexed portal page links to it, and it carries `noindex, nofollow`
— which also suppresses its canonical and hreflang alternates and keeps it out of the sitemap. The
spec asks for `noindex` only on the two token-bearing pages. This is a decision about what search
engines see, which belongs to the repository owner.

**`PORTAL-VISUAL` — the portal never received the admin area's visual design pass.** Spec
`2026-09-06-admin-visual-design.md` §9. The admin area now has a token layer, primitives, and dark
mode; the portal inherits the tokens (`src/app.css`) but keeps its pre-existing markup and
components. What a portal pass still owes: adopt the ten `ui/` primitives in place of the portal's
own ad hoc markup; merge `portal/Badge.svelte` into `ui/Badge.svelte` rather than keeping two badge
components; decide how `--tc-primary` (an operator's arbitrary branding colour) composes with
`--ui-accent` (the token layer's own accent) when an operator has set both — nothing today resolves
that conflict; and give the portal a `prefers-color-scheme` dark palette that survives three
operator-chosen colours, since `--tc-primary`, background, and text are each independently free-form
hex values today. **The new `admin-palette.test.ts` guard does not scan
`src/lib/components/portal`** — it was written to cover the admin area this pass touched, and that
directory still contains raw palette classes (`bg-emerald-50 text-emerald-900 ring-emerald-200` in
at least one component), so the portal must not be assumed clean on the strength of the guard test
passing.

### Performance, all on hot paths

**`AGREEMENT-PROBE` — the delivery re-check costs a query even when nothing is gated.** 3c.
`narrowByAgreements` asks `requirementsByDocument` before it can know the answer is empty, so every
gated download and every portal list pays a round trip to learn that no document carries an
agreement — the state a deployment is in until an operator configures one. Both callers already join
`document`; folding `document.tier` and the two group joins into that select would make it free.

**`GRANT-COUNT` — `countGrantDocuments` fetches rows to count them.** 3c. For a tier-wide grant that
is the whole catalogue over the wire to produce an integer, once per due grant in a six-hourly job.
The fix needs `AGREEMENT-PROBE` first.

**`VERSION-BODY` — `effectiveVersion` fetches every candidate version's full `bodyMd`.** 3c.
Locale-completeness needs only `(versionId, locale)`; the body is needed only to render. Pre-existing
code that `validAcceptance` put on the download path.

**`LABELS-FULL-SCAN` — `labelIdsForDomain` reads the whole `domain_label` table.** D2. On the
verification path, deliberately: the wildcard rule lives once in `patternMatches` and a `LIKE` in SQL
would be a second implementation that drifts. Bounded by the operator's label list times the domains
a CRM has asserted, so it is a scaling question, not a bug.

**`AUDIT-COUNT` — the audit-sink coverage panel runs `count(*)` on `audit_event`.** B1 §4.1. That
table is append-only and grows with the deployment's age.

**`NAV-BADGE` — the sink backlog badge is a query on every admin page render.** B1 §4.2.

### Test suite

**`SMTP-ATTACH` — nothing proves the SMTP adapter attaches the acceptance record.** 3c and 3d.
`createSmtpMailer`'s pass-through to nodemailer is unexercised; `mail-queue.test.ts` proves the *queue*
resolves a storage key at send time against a fake adapter. **Verified still open on 2026-09-06** —
no test imports `createSmtpMailer` at all.

**`SYSLOG-RESET` — no test pins the reset-after-write mapping `self-hosting.md` §13 promises.**
B2. A receiver that resets *after* taking a batch reports `network`, so every batch is delivered,
recorded failed, retried forever and duplicated into the SIEM. Traced by hand, never asserted; it
rests on the `ended` flag gating the `end` and `close` handlers. The integration suite covers only a
reset arriving *during* the write.

**`UPLOAD-E2E` — no end-to-end test covers the admin file upload.** Open since Phase 2. The page-count
and size caps are unit-tested and the route that applies them has never been driven by a browser.

**`UNSCOPED-DELETES` — integration files sweep tables wholesale in a shared database.** D2 §5.
`nda-delivery.test.ts`'s `reset()` deletes every `staff_user`, `api_token`, `api_token_read`,
`api_token_label` and `domain_label` row; `labels.test.ts` and `api-reads.test.ts` leak rows and clean
up little or nothing. The order is correct at HEAD and was walked FK by FK, but it is load-bearing:
this cost three separate order-dependent failures during D2, and one new NO-ACTION foreign key onto
`api_token` or `staff_user` reopens the class. `facts.test.ts` and `rule-label-decision.test.ts` show
the scoped pattern.

**`AUTH-FLAKE` — `auth.spec.ts:92` fails occasionally under full-suite load, undiagnosed.**
Phase 4 §6.2 disproved the contention hypothesis and ruled out silent retries (`retries` is 0). It
did not reproduce in three full runs or twenty single-worker repeats. The next attempt should capture
the received URL from a real full-suite failure before changing anything. Note `--repeat-each` is not
a valid stressor for this suite — workers collide on the shared `admin` fixture account.

**`MAIL-SPAN-FLAKE` — `mail-queue.test.ts`'s span-count assertion is intra-file order sensitive.**
D2. A module-level `recordingSpans()` accumulator; surfaces only under a combined file+test shuffle.

**`FLOOD-FLAKE` — `request.spec.ts`'s flood case is intermittent under the full suite.** 3c,
partially mitigated. The limiter is keyed on the client address, which every worker shares, and four
specs now clear the table with `not(like(key, 'request:email:%'))` — which spares the flood's own
buckets but still deletes everyone else's. The real fix is per-spec buckets rather than a shared
address key.

**`TWO-SERVERS` — the e2e run starts two application servers against one database.** Open since
Phase 2. The `origin` project's server exists only to prove canonical URLs come from `BASE_URL`, but
it runs migrations and the full job runner too. Nothing has gone wrong because of it, and it is the
first thing to suspect when something does.

### Environment and tooling

**`OPENSSL` — `openssl` is an undeclared prerequisite of the integration suite.** B2.
`tests/helpers/syslog-server.ts` shells out to `openssl req -x509` for the syslog adapter's 14 TLS
tests. Nothing in `package.json` or the CI workflow names it. Present on `ubuntu-latest`, so CI is
green — but a runner without it, or with a build old enough to reject `-addext`, fails the whole file
with an `execFileSync` error that reads as a broken adapter. Either declare it or generate the
certificate in Node. A checked-in fixture certificate is the third option and the worst one: it
expires.

**`BOM-LINT` — a literal U+FEFF has slipped into source three times.** B2. The syslog format prefixes
its payload with a UTF-8 BOM (RFC 5424 §6.4) and the rule is to write it as `\ufeff`, never as the
character. Three occurrences during B2, every one caught, twice only by a deliberate byte-scan. An
eslint rule turns the fourth into a failed lint instead of a fourth catch — or a miss.

**`DEV-PG-PORT` — the dev Postgres container publishes no host port, and `.env` reaches a stale one.**
Phase 4 §2.5, confirmed still present in §6.4. `matchory-trust-center-postgres-1` publishes nothing;
a leftover `phase-3a-scope-is-a-set-postgres-1` container answers on `127.0.0.1:5433`, which is where
`DATABASE_URL` points. Integration tests use Testcontainers and e2e mints its own database, so no
test is affected — but `docker rm` of a long-finished phase's container is reasonable housekeeping and
would silently break the dev environment, with a symptom pointing at nothing obvious.

**`S3-VERIFY` — the audit sink's object-lock premises are unverified against real Amazon S3.**
B1, and the oldest item here. Both hold against MinIO (`specs/2026-09-04-audit-sink-spike.md`) and both
are what the S3 Object Lock documentation specifies, which is weaker than having run them. Against a
bucket with object lock and a governance default: PUT an object; **PUT the same key again — it must
add a version, not be refused**, because §5.2's deterministic key and the whole retry path depend on
it; `list-object-versions` shows two; attempt a delete without `s3:BypassGovernanceRetention` (refused)
and with it (succeeds). Then replace the "not verified against Amazon" wording in the design's §16, its
Sources list, and `self-hosting.md` §13. Minutes, once credentials exist.

### History and records

**`A-MERGE-LABEL` — subsystem A's merge commit calls it "subsystem D".** `a9c56a3` reads
`Merge branch 'feat/event-egress' — subsystem D: event egress`. The decomposition
(`specs/2026-08-31-integrations-decomposition.md` §4) assigns **A** to event egress and **D** to the
inbound API. A reader following the letters looks for event egress under D and finds the inbound API.
`main` is still unpushed as of 2026-09-06, so this remains rewritable; once pushed, leave it and
correct it in prose.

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
- **Per-domain token scoping.** Inbound API spec §13, reconsidered and deferred again during D2's
  planning on 2026-09-05. §12.2's containment — `RULE_PATTERN` admits no
  catch-all — and §5.3's label authority stand in its place.
- **The company-cohort axis.** Inbound API spec §12.1 is the argument for revisiting it: a label binds
  to whoever controls a domain, not to a company. It fixes subdomain takeover, silent loss on a domain
  change, and two companies sharing a domain.
- **Attribute facts with predicates** (`arr >= 100000`). Inbound API spec §13. A predicate language is
  a large permanent surface and every operator-facing form has to render it.
- **Public-suffix awareness in `RULE_PATTERN`.** Inbound API spec §12.2. `*.co.uk`, `*.vercel.app` and
  `*.github.io` are valid rule *and* fact patterns. Pre-dates D; D made it reachable by a token rather
  than only by a staff form, which raises its priority without making it D's to fix.
- **Per-request read evidence** — timing and caller IP. Inbound API spec §13; §8.2's ledger is per
  token per day.
- **The syslog adapter buffers a whole batch before writing it.** B2. At the 8 MiB ceiling the framed
  array and its concatenation exist at once. Worth doing only alongside `SYSLOG-RESET`, because
  `ended = true` is set in the single write callback that separates a graceful mid-batch FIN from a
  completed write — the one part of that subsystem that has already been wrong once.

---

## Closed

Kept with the date and the evidence, so the backlog records what was once considered — and so the
next reader does not re-verify what has been verified.

**Closed by the 2026-09-06 consolidation**, all inherited from the phase 1–3 records and all
confirmed shipped by reading the code:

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
| "The B1 plan's checkboxes were never ticked" | moot — `docs/superpowers/plans/` was deleted on 2026-09-06 |
| "Subsystem A has no carry-over document" | moot — all twelve carry-overs were deleted on 2026-09-06, so A's record is now in the same place as every other subsystem's: the specs, this file, and git history |
