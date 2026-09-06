# Subsystem D2 — Labels, facts and the rule change — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an external system assert operator-defined labels against domain patterns, and let an
operator write an access rule that fires only when a label is asserted — without a token ever
recomputing a decision that was already recorded.

**Architecture:** Three new tables (`label`, `domain_label`, `api_token_label`) and one new nullable
column (`access_rule.required_label_id`). The decision engine gains a **candidate filter**, not a new
tie-break: a rule whose label requirement is unmet leaves the candidate set before `matchRule` runs,
except that a filtered-out **refusal** degrades the decision to `review` rather than falling through.
`domainIsRuleMatched` — the second, live caller of `matchRule`, on the delivery path — is made
label-**blind** by predicate, which is the only reason "facts never recompute a decision" is true
rather than hoped for.

**Tech Stack:** SvelteKit (adapter-node), Drizzle + postgres-js, Postgres 18, Vitest, Playwright. No
new runtime dependency.

**Spec:** `docs/superpowers/specs/2026-09-05-inbound-api-design.md`. D2 is §15's second stage and
covers §4, §5 (including §5.6's acceptance-path predicate), §6, §9's label and facts surfaces, and
the `api.fact.*` action names reserved in §8.1. **D1 — tokens, the guard, `activity:read`, the read
ledger and the token admin surface — is already merged at `0ee3efb` and is not rebuilt here.**

**Carry-over to read before starting:** `docs/superpowers/subsystem-d1-carryover.md`. §6 of that
document lists what D1 learned the hard way and this plan assumes; §2.1 records that
`audit_event_actor_type_check` **already permits `api-token`**, so D2 needs no migration for the
actor and no change to the admin audit filter.

## Global Constraints

- **Formatting:** tabs, single quotes, no trailing commas, 100-column print width (`.prettierrc`).
  Run `pnpm format` before every commit.
- **Comments explain _why_,** naming the failure mode prevented or the spec section (`spec §6.2`).
  Match the surrounding density; do not restate the code.
- **No new dependency.**
- **Lazy singletons hold:** importing any module must not open a connection or require configured
  environment. `env -i pnpm check && env -i pnpm build` must both exit 0.
- **No route added here sets or reads a cookie.** `tests/e2e/security.spec.ts` asserts this
  permanently; D2 must not weaken it.
- **`/api/v1/**` is never locale-prefixed.** `hooks.ts`'s `reroute` must not be touched.
- **Action names are permanent once written.** D2 writes exactly three: `api.fact.asserted`,
  `api.fact.retracted`, `api.fact.deleted`. All three are reserved in spec §8.1. Do not invent
  others; `label.created` and `label.deleted` follow the existing `<type>.<verb>` convention and are
  the only additions beyond them.
- **The audit log's personal-data invariant:** requester personal data appears in `audit_event` only
  in `ip`, `ua` and `actor_id` — never in `meta`, never in `subject_id`. A **domain pattern is
  company data and is allowed** in `meta` (spec §8.1); an email address is not.
- **`api_token.id` is the actor id for every `api-token` event.** Never the token's name, never its
  lookup, never its digest.
- **Migrations:** `pnpm db:generate`, then **read the generated SQL before committing** and keep
  `drizzle/meta/` consistent. There is no `db:push` and none may be added. The next number is
  `0030`.
- **`RULE_PATTERN` must not be widened.** Spec §12.2: it requires at least two dot-separated labels
  after an optional `*.`, so there is no catch-all, so a leaked `facts:write` token cannot reach a
  domain no operator already wrote a rule for. Task 2 makes that a test.

## Two rulings this plan settles, which the spec left open

**Ruling A — per-domain token scoping is deferred again, deliberately.** Spec §13 defers it "on scope
grounds alone" and asks D2 to reconsider rather than inherit the deferral. Reconsidered and deferred:
D2 builds §5.3's token→label authority, which the spec requires, and no per-domain allow-list.
Containment remains the labels a token may assert plus `RULE_PATTERN` having no catch-all (§12.2),
and Task 2 turns the second of those from an accident into a test. Task 13 rewrites the §13 bullet so
the next reader sees a decision with a date, not a third silent pass. *Costs if wrong:* a leaked
`facts:write` token can assert its labels against any domain an operator wrote a rule for, rather
than only the domains it was scoped to.

**Ruling B — a known label the token may not assert is a 422, exactly like an unknown one.** §5.3
says a `PUT` "replaces only within the set of labels the token may assert" and that labels outside
that set are "left untouched"; it does not say what happens when the caller *names* one. Silently
accepting it would make a CRM believe it set `partner` while nothing ever said otherwise — the silent
failure §12.1 calls the hardest kind to notice. So naming a label outside the token's authority
fails the whole request with a 422 naming the label. §5.3's "left untouched" then governs exactly
what it was written for: labels the caller **did not name** are neither added nor removed, and the
response still reports the full resulting set so the caller sees what it does not control. *Costs if
wrong:* a partially-authorised sync fails whole instead of applying its authorised half, and the
caller must narrow what it sends.

---

## File Structure

**Created:**

| File                                              | Responsibility                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| `src/lib/server/db/schema/labels.ts`              | `label`, `domainLabel`, `apiTokenLabel`                              |
| `src/lib/server/access/labels.ts`                 | Label store, `LabelInUse`, and `labelIdsForDomain` — the decision-path read |
| `src/lib/server/api/facts.ts`                     | Fact store: assert (authority-bounded), read, staff delete           |
| `src/routes/api/v1/facts/+server.ts`              | `PUT` and `GET /api/v1/facts`                                        |
| `src/routes/(admin)/admin/labels/+page.server.ts` | List, create, delete                                                 |
| `src/routes/(admin)/admin/labels/+page.svelte`    | The table and the create form                                        |
| `src/routes/(admin)/admin/facts/+page.server.ts`  | List, delete, and the "satisfies no rule" computation                |
| `src/routes/(admin)/admin/facts/+page.svelte`     | The table and the warning                                            |
| `tests/unit/rule-labels.test.ts`                  | §6.1 fall-through, §6.2 deny degradation, §12.2 containment          |
| `tests/unit/pattern-overlap.test.ts`              | `patternsOverlap`                                                    |
| `tests/unit/audit-meta-keys.test.ts`              | §12.4's approved-key snapshot                                        |
| `tests/integration/labels.test.ts`                | Schema constraints and the label store                               |
| `tests/integration/facts.test.ts`                 | Assertion idempotency, authority bounding, the full-set response     |
| `tests/integration/rule-label-decision.test.ts`   | `decideFromRules` and `domainIsRuleMatched` against a real database  |
| `tests/e2e/facts.spec.ts`                         | The CRM journey and its negative                                     |

**Modified:**

| File                                                  | Change                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| `src/lib/server/db/schema/access.ts`                  | `accessRule.requiredLabelId`                                      |
| `src/lib/server/db/schema/index.ts`                   | Re-export the new tables                                          |
| `src/lib/server/access/rules.ts`                      | `patternsOverlap`; `RuleForMatching.requiredLabelId`; the candidate filter; `ruleSchema` |
| `src/lib/server/access/verify.ts`                     | Load the domain's labels; pass them in; write `labelFiltered`     |
| `src/lib/server/nda/acceptance.ts`                    | §5.6's label-blind predicate                                      |
| `src/lib/server/api/tokens.ts`                        | `createToken` takes `labelIds`; `tokenLabelIds`; `listTokens` carries labels |
| `src/routes/(admin)/admin/tokens/new/+page.server.ts` | Assertable-label picker                                           |
| `src/routes/(admin)/admin/tokens/new/+page.svelte`    | The checkboxes                                                    |
| `src/routes/(admin)/admin/tokens/+page.svelte`        | A labels column                                                   |
| `src/routes/(admin)/admin/rules/new/+page.server.ts`  | `requiredLabelId` on the form                                     |
| `src/routes/(admin)/admin/rules/[id]/+page.server.ts` | `requiredLabelId` on the form                                     |
| `src/routes/(admin)/admin/rules/**/+page.svelte`      | The label select                                                  |
| `src/lib/admin/sections.ts`                           | Two nav entries                                                   |
| `messages/en.json`, `messages/de.json`                | New keys                                                          |
| `docs/self-hosting.md`                                | §14: facts, labels, and what a `facts:write` token can reach      |
| `docs/superpowers/specs/2026-09-05-inbound-api-design.md` | §13's per-domain-scoping bullet, per Ruling A                 |

**Why `labels.ts` holds all three tables.** `domain_label.asserted_by` references `api_token.id`, so
`labels.ts` imports `api.ts`. If `api_token_label` lived in `api.ts` the import would run both ways.
One direction only: `access.ts` → `labels.ts` → `api.ts` → `staff.ts`.

**Why `labelIdsForDomain` lives in `access/labels.ts` and not in `api/facts.ts`.** It is read on the
verification path, which is an access concern; `api/` is the inbound surface. A decision-path read
importing from the API's own module would invert the dependency the spec draws in §5.4.

---

## Task 1: Schema and migration

**Files:**

- Create: `src/lib/server/db/schema/labels.ts`
- Modify: `src/lib/server/db/schema/access.ts`, `src/lib/server/db/schema/index.ts`
- Create: `drizzle/0030_*.sql` (generated)
- Test: `tests/integration/labels.test.ts`

**Interfaces:**

- Consumes: `apiToken` from `./api`, `staffUser` from `./staff`.
- Produces: `label`, `domainLabel`, `apiTokenLabel` tables; `accessRule.requiredLabelId`.

- [ ] **Step 1: Write the failing schema tests**

`tests/integration/labels.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRule, apiToken, domainLabel, label } from '../../src/lib/server/db/schema';
import { eq } from 'drizzle-orm';
import { rejectionCause } from '../helpers/db';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

async function seedLabel(key = `k-${randomUUID().slice(0, 8)}`): Promise<string> {
	const [row] = await db.insert(label).values({ key }).returning({ id: label.id });
	return row!.id;
}

async function seedApiToken(): Promise<string> {
	const [row] = await db
		.insert(apiToken)
		.values({
			name: 'facts',
			lookup: `l-${randomUUID()}`,
			tokenHash: 'x'.repeat(64),
			capabilities: ['facts:write'],
			createdBy: await seedStaff(db)
		})
		.returning({ id: apiToken.id });
	return row!.id;
}

describe('label schema', () => {
	// `rejectionCause` returns the database's own message, not an error object:
	// Drizzle wraps the driver error and `message` is only `Failed query: …`,
	// so the cause is where the constraint name lives. Asserted on the full
	// name, not a prefix — D1's carry-over records a test that passed on a
	// substring of a longer auto-generated name.
	it('refuses two labels sharing a key', async () => {
		const key = `dup-${randomUUID().slice(0, 8)}`;
		await db.insert(label).values({ key });

		const cause = await rejectionCause(db.insert(label).values({ key }));
		expect(cause).toContain('violates unique constraint');
		expect(cause).toContain('label_key_unique');
	});

	it('refuses one pattern carrying the same label twice', async () => {
		const labelId = await seedLabel();
		const assertedBy = await seedApiToken();
		const row = { pattern: '*.acme.example', labelId, assertedBy };

		await db.insert(domainLabel).values(row);

		const cause = await rejectionCause(db.insert(domainLabel).values(row));
		expect(cause).toContain('domain_label_pattern_label_unique');
	});

	// This constraint is what makes the admin refusal in spec §9 a database
	// guarantee rather than a check somebody remembers to write.
	it('refuses to delete a label a rule requires', async () => {
		const labelId = await seedLabel();
		await db
			.insert(accessRule)
			.values({ pattern: 'acme.example', action: 'auto_approve', requiredLabelId: labelId });

		const cause = await rejectionCause(db.delete(label).where(eq(label.id, labelId)));
		expect(cause).toContain('violates foreign key constraint');
		expect(cause).toContain('access_rule_required_label_id_label_id_fk');
	});

	// The inverse of the rule case, and deliberately not symmetrical: a fact is
	// re-assertable state a CRM owns, a rule is policy an operator wrote.
	it('deletes the facts carrying a label that is deleted', async () => {
		const labelId = await seedLabel();
		await db.insert(domainLabel).values({
			pattern: 'gone.example',
			labelId,
			assertedBy: await seedApiToken()
		});

		await db.delete(label).where(eq(label.id, labelId));

		const rows = await db.select().from(domainLabel).where(eq(domainLabel.labelId, labelId));
		expect(rows).toHaveLength(0);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm test:integration tests/integration/labels.test.ts`
Expected: FAIL — `domainLabel` is not exported and `requiredLabelId` does not exist.

- [ ] **Step 3: Write the schema**

`src/lib/server/db/schema/labels.ts`:

```ts
import { pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { apiToken } from './api';

/**
 * An operator-defined label an external system may assert against a domain
 * (spec §4). Rows, not free text: the API may only assert a key that already
 * exists, because a token scoped to a set of labels can reach every label the
 * moment naming a new one creates it.
 */
export const label = pgTable('label', {
	id: uuid('id').primaryKey().defaultRandom(),
	key: text('key').notNull().unique(),
	description: text('description'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

/**
 * A fact: this domain pattern carries this label, asserted by this token.
 *
 * `pattern` reuses `RULE_PATTERN` and `patternMatches` from
 * `access/rules.ts` verbatim (spec §5.1) — one implementation of "does this
 * domain match this pattern", not two that drift.
 *
 * `asserted_by` survives the token's revocation: a fact outlives the
 * integration that wrote it, which is exactly why spec §9 gives staff a delete.
 */
export const domainLabel = pgTable(
	'domain_label',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		pattern: text('pattern').notNull(),
		labelId: uuid('label_id')
			.notNull()
			// Cascade, unlike the rule reference: a fact is re-assertable state a
			// CRM owns, so a label's removal removing its facts loses nothing an
			// operator authored. A rule is policy, and deleting one silently would.
			.references(() => label.id, { onDelete: 'cascade' }),
		assertedBy: uuid('asserted_by')
			.notNull()
			.references(() => apiToken.id),
		assertedAt: timestamp('asserted_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [unique('domain_label_pattern_label_unique').on(table.pattern, table.labelId)]
);

/**
 * Which labels a token may assert (spec §5.3). Without this bound, declarative
 * sync and scoped tokens contradict each other: a token scoped to `customer`
 * sending the full set for a domain would retract `partner`, a label it was
 * explicitly not trusted with.
 */
export const apiTokenLabel = pgTable(
	'api_token_label',
	{
		tokenId: uuid('token_id')
			.notNull()
			.references(() => apiToken.id, { onDelete: 'cascade' }),
		labelId: uuid('label_id')
			.notNull()
			.references(() => label.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.tokenId, table.labelId] })]
);
```

In `src/lib/server/db/schema/access.ts`, add the import and the column to `accessRule` (after
`priority`, before `note`):

```ts
import { label } from './labels';
```

```ts
		// A rule that fires only while a third-party system vouches for the
		// domain (spec §6). Nullable: an unconditional rule is the normal case
		// and predates this column. `restrict`, so deleting a label a rule
		// depends on is refused at the database — spec §9's refusal is a
		// constraint, not a check somebody remembers.
		requiredLabelId: uuid('required_label_id').references(() => label.id, {
			onDelete: 'restrict'
		}),
```

In `src/lib/server/db/schema/index.ts`, re-export the new module alongside the others:

```ts
export * from './labels';
```

- [ ] **Step 4: Generate and read the migration**

```bash
pnpm db:generate
```

Read `drizzle/0030_*.sql` before doing anything else. It must contain exactly: three `CREATE TABLE`
statements, one `ALTER TABLE access_rule ADD COLUMN required_label_id uuid`, four foreign keys with
the delete behaviours above, and the two unique constraints. If it contains a `DROP`, stop and
work out why — nothing here removes anything.

Confirm the two constraint names the Step 1 tests assert on (`label_key_unique`,
`access_rule_required_label_id_label_id_fk`) are the names Drizzle actually generated. If they
differ, **the test is what changes** — renaming a constraint to satisfy a test is how a migration
starts describing something other than the database.

- [ ] **Step 5: Migrate and run the tests**

Run: `pnpm db:migrate && pnpm test:integration tests/integration/labels.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 6: Prove the delete behaviours are the migration's and not the ORM's**

Run against the dev database directly, because a cascade written in Drizzle and absent from the SQL
is a defect the ORM would hide:

```bash
psql "$DATABASE_URL" -c "\d domain_label" -c "\d access_rule" | grep -A2 'Foreign-key'
```

Expected: `domain_label_label_id_label_id_fk` shows `ON DELETE CASCADE`;
`access_rule_required_label_id_label_id_fk` shows `ON DELETE RESTRICT`.

- [ ] **Step 7: Commit**

```bash
pnpm format
git add src/lib/server/db/schema drizzle tests/integration/labels.test.ts
git commit -m "feat(labels): the label, domain_label and api_token_label tables"
```

---

## Task 2: `patternsOverlap`, and the containment `RULE_PATTERN` provides by accident

**Files:**

- Modify: `src/lib/server/access/rules.ts`
- Test: `tests/unit/pattern-overlap.test.ts`, `tests/unit/access-rules.test.ts`

**Interfaces:**

- Consumes: `patternMatches`, `RULE_PATTERN` from `access/rules.ts`.
- Produces: `patternsOverlap(a: string, b: string): boolean` — used by Task 11's admin warning.

**Why this task exists at all.** Spec §12.2: a leaked `facts:write` token cannot reach a domain no
operator has already written a rule for, because `RULE_PATTERN` has no catch-all. That is the
strongest containment D has, it rests on a regex whose comment says nothing about it, and the day
somebody adds a catch-all for a "default policy" feature it evaporates with no test failing.

- [ ] **Step 1: Write the failing containment test**

Append to `tests/unit/access-rules.test.ts`:

```ts
describe('RULE_PATTERN containment (spec §12.2)', () => {
	// Not a style rule. A catch-all pattern would let one rule fire for every
	// domain, and a leaked `facts:write` token could then reach any domain by
	// asserting a label — the containment the inbound API's §12.2 leans on is
	// exactly "an operator must have written a rule for this domain first".
	it('rejects every catch-all shape', () => {
		for (const pattern of ['*', '*.', '*.example', 'example', '.example', '*.*', '**.example']) {
			expect(RULE_PATTERN.test(pattern)).toBe(false);
		}
	});

	it('requires at least two dot-separated labels after an optional wildcard', () => {
		expect(RULE_PATTERN.test('acme.example')).toBe(true);
		expect(RULE_PATTERN.test('*.acme.example')).toBe(true);
		expect(RULE_PATTERN.test('acme')).toBe(false);
		expect(RULE_PATTERN.test('*.acme')).toBe(false);
	});
});
```

`tests/unit/pattern-overlap.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { patternsOverlap } from '../../src/lib/server/access/rules';

describe('patternsOverlap', () => {
	it('is true for identical patterns', () => {
		expect(patternsOverlap('acme.example', 'acme.example')).toBe(true);
		expect(patternsOverlap('*.acme.example', '*.acme.example')).toBe(true);
	});

	// Spec §12.1's fourth cost, and the whole reason this function exists: the
	// operator types the exact form, the CRM asserts the wildcard, and nothing
	// ever matches both.
	it('is false for a bare domain against its own wildcard', () => {
		expect(patternsOverlap('acme.example', '*.acme.example')).toBe(false);
		expect(patternsOverlap('*.acme.example', 'acme.example')).toBe(false);
	});

	it('is true when a wildcard covers an exact pattern', () => {
		expect(patternsOverlap('*.acme.example', 'eu.acme.example')).toBe(true);
		expect(patternsOverlap('eu.acme.example', '*.acme.example')).toBe(true);
	});

	it('is true for nested wildcards, which share every deeper domain', () => {
		expect(patternsOverlap('*.acme.example', '*.eu.acme.example')).toBe(true);
		expect(patternsOverlap('*.eu.acme.example', '*.acme.example')).toBe(true);
	});

	it('is false for a wildcard that only looks like a suffix', () => {
		expect(patternsOverlap('*.acme.example', '*.evilacme.example')).toBe(false);
		expect(patternsOverlap('*.acme.example', '*.acme.test')).toBe(false);
	});
});
```

- [ ] **Step 2: Run both and watch them fail**

Run: `pnpm test:unit tests/unit/pattern-overlap.test.ts tests/unit/access-rules.test.ts`
Expected: FAIL — `patternsOverlap` is not exported. The `RULE_PATTERN` cases may already pass; that
is fine and is the point of pinning them.

- [ ] **Step 3: Implement `patternsOverlap` and extend the constant's comment**

In `src/lib/server/access/rules.ts`, extend the `RULE_PATTERN` docstring with the second reason:

```ts
/**
 * The shape `patternMatches` understands: an exact domain, or one leading `*.`.
 * Enforced when a rule is entered, so a pattern that could never match anything
 * is rejected at the form rather than discovered at decision time.
 *
 * **It must not be widened to admit a catch-all.** At least two dot-separated
 * labels are required after the optional `*.`, so no rule can match every
 * domain — which is the bound that stops a leaked `facts:write` token from
 * reaching a domain no operator wrote a rule for (inbound API spec §12.2).
 * Pinned by tests/unit/access-rules.test.ts.
 */
```

Add, directly below `patternMatches`:

```ts
/**
 * Whether any domain could match both patterns at once.
 *
 * Asked of a fact and a rule, not of two rules: spec §12.1's fourth cost is two
 * parties authoring two patterns that never meet — the operator writes
 * `acme.example`, the CRM asserts `*.acme.example`, and auto-approval silently
 * never fires because a bare domain does not match its own wildcard. The admin
 * facts view uses this to say so before a requester ever hits it.
 */
export function patternsOverlap(a: string, b: string): boolean {
	const left = a.trim().toLowerCase();
	const right = b.trim().toLowerCase();

	const leftWild = left.startsWith('*.');
	const rightWild = right.startsWith('*.');

	if (!leftWild && !rightWild) return left === right;
	if (leftWild && !rightWild) return patternMatches(left, right);
	if (!leftWild && rightWild) return patternMatches(right, left);

	// Two wildcards share every domain deeper than the longer suffix. Compared
	// with the leading dot kept, for the reason `patternMatches` keeps it:
	// without it `*.evilacme.example` would look like a subtree of
	// `*.acme.example`.
	const leftSuffix = left.slice(1);
	const rightSuffix = right.slice(1);

	return leftSuffix.endsWith(rightSuffix) || rightSuffix.endsWith(leftSuffix);
}
```

- [ ] **Step 4: Run both and watch them pass**

Run: `pnpm test:unit tests/unit/pattern-overlap.test.ts tests/unit/access-rules.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
pnpm format
git add src/lib/server/access/rules.ts tests/unit
git commit -m "feat(access): patternsOverlap, and pin the containment RULE_PATTERN provides"
```

---

## Task 3: The label candidate filter in `decideFromRules`

**Files:**

- Modify: `src/lib/server/access/rules.ts`
- Test: `tests/unit/rule-labels.test.ts`

**Interfaces:**

- Consumes: `matchRule`, `patternMatches`, `honouredTiers`.
- Produces:
  - `RuleForMatching` gains `requiredLabelId: string | null`
  - `RuleDecision` gains `labelFiltered: string[]`
  - `decideFromRules(rules, domain, assertedLabelIds: readonly string[]): RuleDecision` — the third
    parameter is **required**, so no caller can forget to pass the labels and silently get the old
    behaviour.

- [ ] **Step 1: Write the failing tests**

`tests/unit/rule-labels.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { decideFromRules, type RuleForMatching } from '../../src/lib/server/access/rules';

const CUSTOMER = '11111111-1111-1111-1111-111111111111';
const SANCTIONED = '22222222-2222-2222-2222-222222222222';

function rule(over: Partial<RuleForMatching> & { id: string }): RuleForMatching {
	return {
		pattern: '*.acme.example',
		action: 'auto_approve',
		tiers: [],
		priority: 100,
		requiredLabelId: null,
		...over
	};
}

describe('decideFromRules with label requirements', () => {
	it('applies a rule whose label is asserted', () => {
		const rules = [rule({ id: 'r1', requiredLabelId: CUSTOMER })];

		const decision = decideFromRules(rules, 'eu.acme.example', [CUSTOMER]);

		expect(decision.action).toBe('auto_approve');
		expect(decision.ruleId).toBe('r1');
		expect(decision.labelFiltered).toEqual([]);
	});

	// Spec §6.1: the unsatisfied rule leaves the candidate set entirely, so a
	// lower-priority rule somebody deliberately wrote can still win. The
	// alternative — degrading the matched rule to `review` — reads the same here
	// and masks that rule the moment it is narrower.
	it('falls through to a lower-priority rule when the label is missing', () => {
		const rules = [
			rule({ id: 'r1', priority: 10, requiredLabelId: CUSTOMER }),
			rule({ id: 'r2', priority: 20, action: 'review' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBe('r2');
		expect(decision.labelFiltered).toEqual(['r1']);
	});

	it('reaches no rule at all when the only candidate is filtered', () => {
		const rules = [rule({ id: 'r1', requiredLabelId: CUSTOMER })];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision).toEqual({
			action: 'review',
			tiers: [],
			ruleId: null,
			labelFiltered: ['r1']
		});
	});

	// Spec §6.2. The filter is monotone the wrong way for a refusal: retracting
	// `sanctioned` would let the lower-priority auto_approve win, so a CRM bug
	// that syncs an empty set widens access. It must fail closed instead.
	it('degrades a filtered-out deny to review rather than falling through', () => {
		const rules = [
			rule({ id: 'deny', priority: 10, action: 'deny', requiredLabelId: SANCTIONED }),
			rule({ id: 'ok', priority: 20, action: 'auto_approve' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBeNull();
		expect(decision.labelFiltered).toEqual(['deny']);
	});

	it('still denies when a satisfied deny stands behind the filtered one', () => {
		const rules = [
			rule({ id: 'deny-labelled', priority: 10, action: 'deny', requiredLabelId: SANCTIONED }),
			rule({ id: 'deny-plain', priority: 20, action: 'deny' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('deny');
		expect(decision.ruleId).toBe('deny-plain');
	});

	// A filtered rule for some other domain was never a candidate here, and
	// naming it would answer a question the operator did not ask.
	it('names only rules that could have applied to this domain', () => {
		const rules = [
			rule({ id: 'here', requiredLabelId: CUSTOMER }),
			rule({ id: 'elsewhere', pattern: '*.other.example', requiredLabelId: CUSTOMER })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.labelFiltered).toEqual(['here']);
	});

	it('is unchanged for a rule set that uses no labels', () => {
		const rules = [rule({ id: 'r1', action: 'auto_approve' })];

		expect(decideFromRules(rules, 'eu.acme.example', [])).toEqual({
			action: 'auto_approve',
			tiers: [],
			ruleId: 'r1',
			labelFiltered: []
		});
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm test:unit tests/unit/rule-labels.test.ts`
Expected: FAIL — `decideFromRules` takes two arguments and `RuleForMatching` has no
`requiredLabelId`.

- [ ] **Step 3: Implement the filter**

In `src/lib/server/access/rules.ts`, extend `RuleForMatching` and `RuleDecision`, then replace
`decideFromRules`:

```ts
export interface RuleForMatching {
	id: string;
	pattern: string;
	action: AccessRuleAction;
	tiers: ScopeTier[];
	priority: number;
	/** null is an unconditional rule, which is every rule written before D2. */
	requiredLabelId: string | null;
}
```

```ts
export interface RuleDecision {
	action: AccessRuleAction;
	/** The blanket tiers this decision may grant. Empty means explicit documents only. */
	tiers: ScopeTier[];
	ruleId: string | null;
	/**
	 * Rules that matched this domain and were dropped for an unmet label
	 * requirement (spec §6.4). Without it an operator debugging "why didn't the
	 * customer rule fire?" sees an ordinary `review` and no answer at all.
	 */
	labelFiltered: string[];
}
```

```ts
/**
 * `assertedLabelIds` is required rather than defaulted: a caller that forgot to
 * pass it would silently get the pre-D2 behaviour, which for a `deny` rule is
 * the widening spec §6.2 exists to prevent.
 */
export function decideFromRules(
	rules: readonly RuleForMatching[],
	domain: string,
	assertedLabelIds: readonly string[]
): RuleDecision {
	const satisfied = (rule: RuleForMatching) =>
		rule.requiredLabelId === null || assertedLabelIds.includes(rule.requiredLabelId);

	const labelFiltered = rules
		.filter((rule) => !satisfied(rule) && patternMatches(rule.pattern, domain))
		.map((rule) => rule.id);

	const matched = matchRule(rules.filter(satisfied), domain);

	// Spec §6.2. §6.1's fall-through is safe in the approve direction and unsafe
	// in the deny direction: a retracted label would take the refusal out of the
	// candidate set and let a lower-priority approval win, so a CRM bug that
	// syncs an empty set is enough to widen access. A refusal that would have
	// won had its label held sends the case to a human instead — which is the
	// right answer to "the system that knew whether this domain was sanctioned
	// did not answer". The `!== 'deny'` guard keeps a satisfied refusal standing
	// behind it: degrading that one would be the widening, not the fix.
	const unfiltered = matchRule(rules, domain);
	const refusalWasFiltered =
		unfiltered !== null && unfiltered.action === 'deny' && !satisfied(unfiltered);

	if (refusalWasFiltered && matched?.action !== 'deny') {
		// No rule decided, so no rule is named. `labelFiltered` carries the one
		// that would have, which is what makes this reconstructible.
		return { action: 'review', tiers: [], ruleId: null, labelFiltered };
	}

	// No rule is not an error and not an approval. An unknown domain reaches a
	// human, which is spec §9.3's "everything else becomes pending" — and it
	// carries no blanket, because nothing decided one.
	if (!matched) return { action: 'review', tiers: [], ruleId: null, labelFiltered };

	return {
		action: matched.action,
		// A rule may name `nda` — the table admits it and the backfill preserved
		// it. `honouredTiers` is the one place this phase refuses to grant it,
		// and Phase 3b deletes that filter rather than hunting for clamps.
		tiers: honouredTiers(matched.tiers),
		ruleId: matched.id,
		labelFiltered
	};
}
```

- [ ] **Step 4: Fix every caller that no longer compiles**

Run: `pnpm check`

`verify.ts` and the existing unit tests will fail. In `verify.ts`, pass `[]` **for this task only**
and leave a marker comment so Task 8 cannot be skipped:

```ts
			// TASK 8 replaces this with the domain's asserted labels. An empty
			// list means every label-gated rule is filtered, which is the
			// fail-closed direction — but it is not the behaviour spec §6 asks for.
			[]
```

Add `requiredLabelId: null` to the rule literals in `tests/unit/access-rules.test.ts` and any other
fixture the checker names.

- [ ] **Step 5: Run the full unit suite**

Run: `pnpm test:unit && pnpm check`
Expected: PASS, 0 errors.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/server/access/rules.ts src/lib/server/access/verify.ts tests/unit
git commit -m "feat(access): a rule whose label is unmet is not a candidate, and a refusal fails closed"
```

---

## Task 4: `domainIsRuleMatched` stays label-blind

**Files:**

- Modify: `src/lib/server/nda/acceptance.ts`
- Test: `tests/integration/rule-label-decision.test.ts`

**Interfaces:**

- Consumes: `matchRule`, `accessRule.requiredLabelId`.
- Produces: nothing new; `domainIsRuleMatched` is module-private.

**Why this is its own task.** Spec §5.5: `decideFromRules` has one call site, `matchRule` has two,
and the second is live — reached from `narrowByAgreements` on **every gated download** and from
`activateGrants`, which **starts a grant's term clock**. Getting this wrong in either direction is
the difference between "facts never recompute a decision" being true and being a hope: share the
filter and a token's assertion activates an inert grant; omit it and a label-gated rule widens an
NDA's domain scope for every domain under the pattern.

- [ ] **Step 1: Write the failing test**

`tests/integration/rule-label-decision.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRule, apiToken, domainLabel, label } from '../../src/lib/server/db/schema';
import { labelIdsForDomain } from '../../src/lib/server/access/labels';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

describe('the acceptance path is label-blind (spec §5.6)', () => {
	it('refuses to widen domain scope for a label-gated auto_approve, even when the label holds', async () => {
		const domain = `${randomUUID().slice(0, 8)}.example`;
		const [labelRow] = await db
			.insert(label)
			.values({ key: `customer-${randomUUID().slice(0, 8)}` })
			.returning({ id: label.id });

		const [token] = await db
			.insert(apiToken)
			.values({
				name: 'crm',
				lookup: `l-${randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: ['facts:write'],
				createdBy: await seedStaff(db)
			})
			.returning({ id: apiToken.id });

		await db.insert(accessRule).values({
			pattern: domain,
			action: 'auto_approve',
			requiredLabelId: labelRow!.id
		});
		await db
			.insert(domainLabel)
			.values({ pattern: domain, labelId: labelRow!.id, assertedBy: token!.id });

		// The label is asserted and the rule matches — decideFromRules would
		// auto-approve. The acceptance path must still see nothing to widen.
		expect(await labelIdsForDomain(db, domain)).toEqual([labelRow!.id]);
		expect(await domainScopeWidens(db, domain)).toBe(false);
	});

	it('still widens for an unconditional auto_approve, which is every pre-D2 rule', async () => {
		const domain = `${randomUUID().slice(0, 8)}.example`;
		await db.insert(accessRule).values({ pattern: domain, action: 'auto_approve' });

		expect(await domainScopeWidens(db, domain)).toBe(true);
	});
});
```

`domainIsRuleMatched` is not exported. Export a **test-only** reader rather than widening the
module's public surface for production callers — add to `src/lib/server/nda/acceptance.ts`:

```ts
/**
 * Exported for the §5.6 test and for nothing else. The predicate it wraps is
 * the reason spec §5.4 is true, and a property that load-bearing must be
 * assertable directly rather than inferred from a download that did not happen.
 */
export const domainScopeWidens = domainIsRuleMatched;
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm test:integration tests/integration/rule-label-decision.test.ts`
Expected: FAIL — the first case returns `true`, because `domainIsRuleMatched` currently ignores
`required_label_id` and a matched `auto_approve` is enough.

- [ ] **Step 3: Add the predicate**

In `src/lib/server/nda/acceptance.ts`, add `requiredLabelId` to the projection:

```ts
	const rules = await db
		.select({
			id: accessRule.id,
			pattern: accessRule.pattern,
			action: accessRule.action,
			priority: accessRule.priority,
			requiredLabelId: accessRule.requiredLabelId
		})
		.from(accessRule);
```

and replace the return, extending the docstring:

```ts
/**
 * Whether an operator has deliberately said this domain is a company they deal
 * with. `matchRule` rather than a second matcher: two implementations of "which
 * rule wins" drift, and this one gates a widening.
 *
 * **It does not read `domain_label`, and it refuses a rule that carries a label
 * requirement** (inbound API spec §5.6). Not for convenience: a label-gated
 * rule does not make the statement this function asks for. It says "this
 * domain, *if* a third-party system currently vouches for it" — a condition an
 * operator wrote for auto-approval, and not evidence for widening an NDA's
 * scope to a whole domain.
 *
 * This is what keeps spec §5.4 true rather than hoped for. Reached from
 * `narrowByAgreements` on every gated download and from `activateGrants`, which
 * starts a grant's term clock; if a label read appeared here, asserting a label
 * would activate an inert grant and retracting one would remove documents from
 * a live grant mid-term.
 *
 * Narrowing only: every rule set that widened acceptance before D2 still does,
 * and only label-gated rules — which could not previously exist — do not.
 */
async function domainIsRuleMatched(db: Db, domain: string): Promise<boolean> {
	// …unchanged body…

	return matched?.action === 'auto_approve' && matched.requiredLabelId === null;
}
```

- [ ] **Step 4: Run it and watch it pass**

Run: `pnpm test:integration tests/integration/rule-label-decision.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Prove the test discriminates**

Temporarily drop `&& matched.requiredLabelId === null`. Re-run. Expected: the first case fails with
`expected true to be false`. Restore the predicate and re-run to green. **A test that passes both
ways proves nothing** — D1's carry-over §5.1 records what it cost to learn that.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/server/nda/acceptance.ts tests/integration/rule-label-decision.test.ts
git commit -m "feat(nda): the acceptance path ignores labels, and refuses a label-gated rule"
```

---

## Task 5: The label store

**Files:**

- Create: `src/lib/server/access/labels.ts`
- Test: `tests/integration/labels.test.ts` (extend)

**Interfaces:**

- Consumes: `label`, `domainLabel` tables; `pgErrorCode` from `../db/errors`; `patternMatches`.
- Produces:
  - `LABEL_KEY: RegExp`, `labelSchema`, `LabelInput`
  - `LabelInUse` (Error)
  - `listLabels(db): Promise<LabelRow[]>` where `LabelRow = { id, key, description, createdAt }`
  - `createLabel(db, input): Promise<string>`
  - `deleteLabel(db, id): Promise<void>` — throws `LabelInUse`
  - `labelsByKey(db, keys: readonly string[]): Promise<Map<string, string>>` — key → id
  - `labelIdsForDomain(db, domain: string): Promise<string[]>`

- [ ] **Step 1: Write the failing tests**

Append to `tests/integration/labels.test.ts`:

```ts
import {
	createLabel,
	deleteLabel,
	labelIdsForDomain,
	labelsByKey,
	LabelInUse
} from '../../src/lib/server/access/labels';

describe('label store', () => {
	it('creates a label and finds it by key', async () => {
		const key = `store-${randomUUID().slice(0, 8)}`;
		const id = await createLabel(db, { key, description: 'A customer' });

		expect(await labelsByKey(db, [key])).toEqual(new Map([[key, id]]));
	});

	it('reports only the keys that exist, so the caller can 422 the rest', async () => {
		const key = `known-${randomUUID().slice(0, 8)}`;
		await createLabel(db, { key, description: null });

		const found = await labelsByKey(db, [key, 'no-such-label']);

		expect([...found.keys()]).toEqual([key]);
	});

	it('refuses to delete a label a rule requires', async () => {
		const id = await createLabel(db, { key: `used-${randomUUID().slice(0, 8)}`, description: null });
		await db
			.insert(accessRule)
			.values({ pattern: 'acme.example', action: 'auto_approve', requiredLabelId: id });

		await expect(deleteLabel(db, id)).rejects.toBeInstanceOf(LabelInUse);
	});

	it('deletes a label nothing references', async () => {
		const id = await createLabel(db, { key: `free-${randomUUID().slice(0, 8)}`, description: null });

		await deleteLabel(db, id);

		expect(await db.select().from(label).where(eq(label.id, id))).toHaveLength(0);
	});
});

describe('labelIdsForDomain', () => {
	// The wildcard rule is `patternMatches`', not SQL's: matching in the query
	// would be a second implementation of "does this domain match this pattern",
	// which spec §5.1 exists to prevent.
	it('matches a domain against exact and wildcard facts, and not against a sibling', async () => {
		const base = randomUUID().slice(0, 8);
		const exact = await createLabel(db, { key: `exact-${base}`, description: null });
		const wild = await createLabel(db, { key: `wild-${base}`, description: null });
		const other = await createLabel(db, { key: `other-${base}`, description: null });
		const assertedBy = await seedApiToken();

		await db.insert(domainLabel).values([
			{ pattern: `eu.${base}.example`, labelId: exact, assertedBy },
			{ pattern: `*.${base}.example`, labelId: wild, assertedBy },
			{ pattern: `*.evil${base}.example`, labelId: other, assertedBy }
		]);

		const ids = await labelIdsForDomain(db, `eu.${base}.example`);

		expect(new Set(ids)).toEqual(new Set([exact, wild]));
	});

	it('does not match a bare domain against its own wildcard', async () => {
		const base = randomUUID().slice(0, 8);
		const wild = await createLabel(db, { key: `bare-${base}`, description: null });

		await db.insert(domainLabel).values({
			pattern: `*.${base}.example`,
			labelId: wild,
			assertedBy: await seedApiToken()
		});

		expect(await labelIdsForDomain(db, `${base}.example`)).toEqual([]);
	});
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm test:integration tests/integration/labels.test.ts`
Expected: FAIL — `src/lib/server/access/labels.ts` does not exist.

- [ ] **Step 3: Write the store**

`src/lib/server/access/labels.ts`:

```ts
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { domainLabel, label } from '../db/schema';
import { pgErrorCode } from '../db/errors';
import { patternMatches } from './rules';
import type { Db } from '../db';

/**
 * A key an operator types and a CRM sends. Lowercase, no spaces and no dots: it
 * travels in a JSON body and appears in `meta`, and a key that needs quoting or
 * escaping in either is a key somebody will get wrong once.
 */
export const LABEL_KEY = /^[a-z0-9][a-z0-9_-]*$/;

/** Thrown when a label a rule depends on is deleted. Mirrors `ScopeGroupInUse`. */
export class LabelInUse extends Error {}

export const labelSchema = z.object({
	key: z.string().trim().toLowerCase().max(50).regex(LABEL_KEY),
	description: z
		.string()
		.trim()
		.max(500)
		.transform((value) => value || null)
		.nullable()
});

export type LabelInput = z.output<typeof labelSchema>;

export interface LabelRow {
	id: string;
	key: string;
	description: string | null;
	createdAt: Date;
}

export async function listLabels(db: Db): Promise<LabelRow[]> {
	return db.select().from(label).orderBy(asc(label.key));
}

export async function createLabel(db: Db, input: LabelInput): Promise<string> {
	const [row] = await db.insert(label).values(input).returning({ id: label.id });
	if (!row) throw new Error('failed to create label');

	return row.id;
}

/**
 * The refusal is the database's, not this function's: `access_rule
 * .required_label_id` is `ON DELETE RESTRICT`, so a rule depending on the label
 * makes the DELETE a 23503. Catching it here rather than counting rules first
 * is what makes the refusal free of a race — spec §9 asks for the same shape
 * `ScopeGroupInUse` already uses.
 *
 * Facts carrying the label cascade and are not a refusal: a fact is state a CRM
 * re-asserts, a rule is policy an operator wrote.
 */
export async function deleteLabel(db: Db, id: string): Promise<void> {
	try {
		await db.delete(label).where(eq(label.id, id));
	} catch (cause) {
		if (pgErrorCode(cause) === '23503') {
			throw new LabelInUse('an access rule still requires this label', { cause });
		}
		throw cause;
	}
}

/**
 * Key → id, for the keys that exist. A key the map does not carry is one the
 * API must refuse with a 422 rather than create (spec §4): an implicit create
 * would mint a label nobody authorised, and would make token scoping
 * meaningless because every token could reach every label by naming a new one.
 */
export async function labelsByKey(
	db: Db,
	keys: readonly string[]
): Promise<Map<string, string>> {
	if (keys.length === 0) return new Map();

	const rows = await db
		.select({ id: label.id, key: label.key })
		.from(label)
		.where(inArray(label.key, [...keys]));

	return new Map(rows.map((row) => [row.key, row.id]));
}

/**
 * Every label asserted for a domain, read on the verification path.
 *
 * Matching happens in `patternMatches` rather than in SQL, deliberately: the
 * wildcard rule — a leading `*.` matching any non-empty subdomain prefix, with
 * the bare domain not matching its own wildcard — exists once, in `rules.ts`
 * (spec §5.1). A `LIKE` in the query would be a second implementation of it,
 * and the two would drift on exactly the case §12.1 warns about.
 *
 * The table is bounded by the operator's own label list times the domains a CRM
 * has asserted, so reading it whole is the cheaper correctness.
 */
export async function labelIdsForDomain(db: Db, domain: string): Promise<string[]> {
	const rows = await db
		.select({ pattern: domainLabel.pattern, labelId: domainLabel.labelId })
		.from(domainLabel);

	return [
		...new Set(
			rows.filter((row) => patternMatches(row.pattern, domain)).map((row) => row.labelId)
		)
	];
}
```

- [ ] **Step 4: Run and watch it pass**

Run: `pnpm test:integration tests/integration/labels.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 5: Commit**

```bash
pnpm format
git add src/lib/server/access/labels.ts tests/integration/labels.test.ts
git commit -m "feat(access): the label store, and the domain's asserted labels"
```

---

## Task 6: A token's assertable labels

**Files:**

- Modify: `src/lib/server/api/tokens.ts`, `src/routes/(admin)/admin/tokens/new/+page.server.ts`,
  `src/routes/(admin)/admin/tokens/new/+page.svelte`,
  `src/routes/(admin)/admin/tokens/+page.server.ts`, `src/routes/(admin)/admin/tokens/+page.svelte`
- Test: `tests/integration/api-tokens.test.ts` (extend)

**Interfaces:**

- Consumes: `apiTokenLabel`, `label`, `listLabels`.
- Produces:
  - `createToken(db, { name, capabilities, expiresAt, staffId, labelIds })` — `labelIds` required,
    `[]` for a token that asserts nothing
  - `tokenLabelIds(db, tokenId): Promise<string[]>`
  - `listTokens(db)` rows gain `labels: string[]` (keys, for display)

**Why `resolveToken` does not grow a labels join.** It runs on every authenticated call, including
every `activity:read` poll. Only the facts routes need the authority set, so they fetch it — one
query on a path that already does three, versus a join on a path that does not need it.

- [ ] **Step 1: Write the failing tests**

Append to `tests/integration/api-tokens.test.ts`:

```ts
describe('token label authority', () => {
	it('stores the labels a token may assert', async () => {
		const labelId = await createLabel(db, {
			key: `auth-${randomUUID().slice(0, 8)}`,
			description: null
		});
		const staff = await seedStaff(db);
		const { id } = await createToken(db, {
			name: 'crm',
			capabilities: ['facts:write'],
			expiresAt: null,
			staffId: staff,
			labelIds: [labelId]
		});

		expect(await tokenLabelIds(db, id)).toEqual([labelId]);
	});

	it('mints a token with no label authority, which can assert nothing', async () => {
		const { id } = await mint('reader');

		expect(await tokenLabelIds(db, id)).toEqual([]);
	});

	// The whole row must fail together: a token that exists with the wrong
	// authority is a credential nobody can reason about, and it is the authority
	// that bounds what a leaked token reaches (spec §12.2).
	it('mints nothing at all when a label id does not exist', async () => {
		const staff = await seedStaff(db);
		const before = await db.select().from(apiToken);

		await expect(
			createToken(db, {
				name: 'broken',
				capabilities: ['facts:write'],
				expiresAt: null,
				staffId: staff,
				labelIds: [randomUUID()]
			})
		).rejects.toThrow();

		expect(await db.select().from(apiToken)).toHaveLength(before.length);
	});
});
```

Update the existing `mint` helper in that file to pass `labelIds: []`.

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm test:integration tests/integration/api-tokens.test.ts`
Expected: FAIL — `createToken` rejects the extra property and `tokenLabelIds` does not exist.

- [ ] **Step 3: Extend the store**

In `src/lib/server/api/tokens.ts`, add the import and change `createToken`:

```ts
import { apiToken, apiTokenLabel, label } from '../db/schema';
```

```ts
export async function createToken(
	db: Db,
	input: {
		name: string;
		capabilities: ApiCapability[];
		expiresAt: Date | null;
		staffId: string;
		/** Which labels this token may assert (spec §5.3). Empty asserts nothing. */
		labelIds: string[];
	}
): Promise<{ id: string; token: string }> {
	const { token, lookup } = mintToken();

	// A transaction, unlike D1's single insert: a token row without its
	// authority is a credential whose scope is wrong rather than absent, and
	// spec §12.2 leans on that scope. The audit event stays outside, which is
	// the pattern `admin/actions.ts` and `delivery/serve.ts` already use.
	const id = await db.transaction(async (tx) => {
		const [row] = await tx
			.insert(apiToken)
			.values({
				name: input.name,
				lookup,
				tokenHash: tokenDigest(token),
				capabilities: input.capabilities,
				createdBy: input.staffId,
				expiresAt: input.expiresAt
			})
			.returning({ id: apiToken.id });

		if (!row) throw new Error('failed to create token');

		if (input.labelIds.length > 0) {
			await tx
				.insert(apiTokenLabel)
				.values(input.labelIds.map((labelId) => ({ tokenId: row.id, labelId })));
		}

		return row.id;
	});

	await recordEvent(db, {
		action: 'api_token.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: id,
		// The name, the capabilities and the label authority — never the
		// credential (spec §3.2), and never the digest.
		meta: { name: input.name, capabilities: input.capabilities, labelIds: input.labelIds }
	});

	return { id, token };
}
```

Add below it:

```ts
/**
 * The labels this token may assert. Read by the facts routes only: it is not
 * part of `resolveToken`, which runs on every authenticated call including
 * every `activity:read` poll and does not need it.
 */
export async function tokenLabelIds(db: Db, tokenId: string): Promise<string[]> {
	const rows = await db
		.select({ labelId: apiTokenLabel.labelId })
		.from(apiTokenLabel)
		.where(eq(apiTokenLabel.tokenId, tokenId));

	return rows.map((row) => row.labelId);
}
```

And extend `listTokens` with the keys, so the admin table can show them:

```ts
export async function listTokens(db: Db) {
	const rows = await db
		.select({
			id: apiToken.id,
			name: apiToken.name,
			capabilities: apiToken.capabilities,
			createdAt: apiToken.createdAt,
			expiresAt: apiToken.expiresAt,
			revokedAt: apiToken.revokedAt,
			lastUsedAt: apiToken.lastUsedAt
		})
		.from(apiToken)
		.orderBy(desc(apiToken.createdAt));

	if (rows.length === 0) return [];

	// One query for every token's labels, not one per token — the same shape
	// `listRules` uses for rule tiers.
	const labelRows = await db
		.select({ tokenId: apiTokenLabel.tokenId, key: label.key })
		.from(apiTokenLabel)
		.innerJoin(label, eq(label.id, apiTokenLabel.labelId))
		.where(
			inArray(
				apiTokenLabel.tokenId,
				rows.map((row) => row.id)
			)
		)
		.orderBy(asc(label.key));

	const byToken = groupByKey(labelRows, (row) => row.tokenId);

	return rows.map((row) => ({
		...row,
		labels: (byToken.get(row.id) ?? []).map((entry) => entry.key)
	}));
}
```

Import `asc`, `inArray` from `drizzle-orm` and `groupByKey` from `../collections`.

- [ ] **Step 4: Wire the mint form**

`src/routes/(admin)/admin/tokens/new/+page.server.ts` — the load returns the labels, and the schema
takes their ids:

```ts
export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	// Offered even when empty: an operator who has not created a label yet must
	// see that the field exists, or `facts:write` looks like a capability with
	// no configuration behind it.
	return { labels: await listLabels(getDb()) };
};
```

```ts
	labelIds: z.array(z.string().uuid()).default([]),
```

```ts
			labelIds: form.getAll('labelIds').map(String),
```

`+page.svelte` — one repeated `labelIds` checkbox per label, in the shape the capability checkboxes
already use (repeated `name`, not `labelIds[0]` — D1's carry-over §3.5 records what the indexed form
costs):

```svelte
{#if data.labels.length > 0}
	<fieldset class="mb-4">
		<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
		<p class="mb-2 text-sm text-neutral-600">{m.admin_token_labels_hint()}</p>
		{#each data.labels as label (label.id)}
			<label class="mr-4 inline-flex items-center gap-2">
				<input
					type="checkbox"
					name="labelIds"
					value={label.id}
					data-testid="token-label-{label.key}"
				/>
				<span class="font-mono text-xs">{label.key}</span>
			</label>
		{/each}
	</fieldset>
{/if}
```

`src/routes/(admin)/admin/tokens/+page.svelte` — add a `labels` column to `COLUMNS` and render it:

```svelte
			{:else if key === 'labels'}
				<span class="font-mono text-xs">{row.labels.join(', ') || '—'}</span>
```

Add the message keys to both catalogs:

| Key                         | `en`                                                                          | `de`                                                                              |
| --------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `admin_token_labels`        | `Assertable labels`                                                            | `Zuweisbare Labels`                                                                |
| `admin_token_labels_hint`   | `Which labels this token may assert. It can neither add nor remove any other.` | `Welche Labels dieses Token setzen darf. Alle anderen kann es weder setzen noch entfernen.` |

- [ ] **Step 5: Run the gate**

Run: `pnpm test:integration tests/integration/api-tokens.test.ts && pnpm check && pnpm test:e2e tests/e2e/api.spec.ts --project=app`
Expected: PASS. The existing e2e mint helper does not check a label box, which is the "asserts
nothing" case and must keep working.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/server/api/tokens.ts "src/routes/(admin)/admin/tokens" messages tests/integration/api-tokens.test.ts
git commit -m "feat(api): a token carries the labels it may assert"
```

---

## Task 7: The fact store

**Files:**

- Create: `src/lib/server/api/facts.ts`
- Test: `tests/integration/facts.test.ts`

**Interfaces:**

- Consumes: `labelsByKey` from `access/labels`, `tokenLabelIds` from `api/tokens`, `domainLabel`,
  `label`, `recordEvent`.
- Produces:
  - `UnknownLabel`, `LabelNotPermitted` (both carry `key`)
  - `FactSet = { pattern: string; labels: string[] }`
  - `assertFacts(db, { tokenId, pattern, labelKeys }): Promise<FactSet>`
  - `readFacts(db, pattern): Promise<FactSet>`
  - `deleteFact(db, { id, staffId }): Promise<boolean>`

- [ ] **Step 1: Write the failing tests**

`tests/integration/facts.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { domainLabel } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import { createLabel } from '../../src/lib/server/access/labels';
import { createToken } from '../../src/lib/server/api/tokens';
import {
	assertFacts,
	deleteFact,
	LabelNotPermitted,
	readFacts,
	UnknownLabel
} from '../../src/lib/server/api/facts';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

/** A token scoped to the labels named, and the keys it may assert. */
async function scopedToken(keys: string[]): Promise<{ tokenId: string; keys: string[] }> {
	const suffix = randomUUID().slice(0, 8);
	const scoped = keys.map((key) => `${key}-${suffix}`);
	const labelIds = [];
	for (const key of scoped) labelIds.push(await createLabel(db, { key, description: null }));

	const { id } = await createToken(db, {
		name: 'crm',
		capabilities: ['facts:write'],
		expiresAt: null,
		staffId: await seedStaff(db),
		labelIds
	});

	return { tokenId: id, keys: scoped };
}

describe('assertFacts', () => {
	it('asserts a label and reports the resulting set', async () => {
		const { tokenId, keys } = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		const result = await assertFacts(db, { tokenId, pattern, labelKeys: keys });

		expect(result).toEqual({ pattern, labels: keys });
		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: keys });
	});

	it('is idempotent — the same PUT twice writes one row and one event', async () => {
		const { tokenId, keys } = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, { tokenId, pattern, labelKeys: keys });
		await assertFacts(db, { tokenId, pattern, labelKeys: keys });

		const rows = await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern));
		expect(rows).toHaveLength(1);

		const events = await queryEvents(db, { action: 'api.fact.asserted', actorId: tokenId });
		expect(events).toHaveLength(1);
	});

	it('retracts a label the caller stopped sending', async () => {
		const { tokenId, keys } = await scopedToken(['customer', 'partner']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, { tokenId, pattern, labelKeys: keys });
		const result = await assertFacts(db, { tokenId, pattern, labelKeys: [keys[0]!] });

		expect(result.labels).toEqual([keys[0]]);

		const events = await queryEvents(db, { action: 'api.fact.retracted', actorId: tokenId });
		expect(events).toHaveLength(1);
		expect(events[0]?.actorType).toBe('api-token');
	});

	// Spec §5.3's whole point: a declarative PUT and a scoped token contradict
	// each other without this bound.
	it('leaves a label outside the token authority standing, and still reports it', async () => {
		const outsider = await scopedToken(['partner']);
		const insider = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, {
			tokenId: outsider.tokenId,
			pattern,
			labelKeys: outsider.keys
		});

		const result = await assertFacts(db, {
			tokenId: insider.tokenId,
			pattern,
			labelKeys: insider.keys
		});

		expect(new Set(result.labels)).toEqual(new Set([...insider.keys, ...outsider.keys]));
	});

	it('refuses an unknown label without writing anything', async () => {
		const { tokenId, keys } = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await expect(
			assertFacts(db, { tokenId, pattern, labelKeys: [...keys, 'no-such-label'] })
		).rejects.toBeInstanceOf(UnknownLabel);

		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });
	});

	// Ruling B. Silently dropping it would let a CRM believe it set a label
	// while nothing ever said otherwise — spec §12.1's hardest failure to notice.
	it('refuses a known label the token may not assert, without writing anything', async () => {
		const other = await scopedToken(['partner']);
		const { tokenId, keys } = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await expect(
			assertFacts(db, { tokenId, pattern, labelKeys: [...keys, other.keys[0]!] })
		).rejects.toBeInstanceOf(LabelNotPermitted);

		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });
	});
});

describe('deleteFact', () => {
	it('deletes a fact and records a staff actor', async () => {
		const { tokenId, keys } = await scopedToken(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;
		await assertFacts(db, { tokenId, pattern, labelKeys: keys });

		const [row] = await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern));
		const staffId = await seedStaff(db);

		expect(await deleteFact(db, { id: row!.id, staffId })).toBe(true);
		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });

		const [event] = await queryEvents(db, { action: 'api.fact.deleted', subjectId: row!.id });
		expect(event?.actorType).toBe('staff');
		expect(event?.actorId).toBe(staffId);
	});

	// The log is append-only, so an event describing a deletion that did not
	// happen is permanent. D1 learned this on `revokeToken`.
	it('does not narrate a deletion that did not happen', async () => {
		const staffId = await seedStaff(db);
		const id = randomUUID();

		expect(await deleteFact(db, { id, staffId })).toBe(false);
		expect(await queryEvents(db, { action: 'api.fact.deleted', subjectId: id })).toHaveLength(0);
	});
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm test:integration tests/integration/facts.test.ts`
Expected: FAIL — `src/lib/server/api/facts.ts` does not exist.

- [ ] **Step 3: Write the store**

`src/lib/server/api/facts.ts`:

```ts
import { and, asc, eq, inArray } from 'drizzle-orm';
import { domainLabel, label } from '../db/schema';
import { recordEvent } from '../audit';
import { labelsByKey } from '../access/labels';
import { tokenLabelIds } from './tokens';
import type { Db } from '../db';

/** A key no `label` row carries. Spec §4: never an implicit create. */
export class UnknownLabel extends Error {
	constructor(readonly key: string) {
		super(`unknown label: ${key}`);
	}
}

/**
 * A key that exists but is outside this token's authority (spec §5.3, Ruling B
 * in the D2 plan). Refused rather than ignored: a silently dropped label leaves
 * a CRM believing it set something it did not.
 */
export class LabelNotPermitted extends Error {
	constructor(readonly key: string) {
		super(`label not permitted for this token: ${key}`);
	}
}

export interface FactSet {
	pattern: string;
	/** Every label on the pattern, including ones the caller does not control. */
	labels: string[];
}

/** Every label on a pattern, by key, ordered so a response is stable. */
export async function readFacts(db: Db, pattern: string): Promise<FactSet> {
	const rows = await db
		.select({ key: label.key })
		.from(domainLabel)
		.innerJoin(label, eq(label.id, domainLabel.labelId))
		.where(eq(domainLabel.pattern, pattern))
		.orderBy(asc(label.key));

	return { pattern, labels: rows.map((row) => row.key) };
}

/**
 * The declarative assert (spec §5.2): the body carries the **complete** label
 * set for the pattern, so a CRM syncs state rather than computing a diff
 * against a view of us it would have to maintain.
 *
 * Bounded by the token's authority in both directions (spec §5.3). Labels the
 * caller did not name and cannot assert are left standing — without that bound
 * a `customer`-scoped token would silently retract `partner` on every sync. The
 * response reports the full resulting set, so the caller sees what it did not
 * control.
 */
export async function assertFacts(
	db: Db,
	input: { tokenId: string; pattern: string; labelKeys: readonly string[] }
): Promise<FactSet> {
	const requested = [...new Set(input.labelKeys)];
	const known = await labelsByKey(db, requested);

	for (const key of requested) {
		if (!known.has(key)) throw new UnknownLabel(key);
	}

	const authority = new Set(await tokenLabelIds(db, input.tokenId));
	for (const key of requested) {
		if (!authority.has(known.get(key)!)) throw new LabelNotPermitted(key);
	}

	const requestedIds = new Set(requested.map((key) => known.get(key)!));

	// One transaction: a partially applied sync is a label set no caller asked
	// for, and the next PUT would report it as current state.
	const changes = await db.transaction(async (tx) => {
		const existing = await tx
			.select({ labelId: domainLabel.labelId })
			.from(domainLabel)
			.where(eq(domainLabel.pattern, input.pattern));

		const held = new Set(existing.map((row) => row.labelId));

		const added = [...requestedIds].filter((id) => !held.has(id));
		// Only within the authority: a label the token cannot assert is not
		// retracted by its absence from the body.
		const removed = [...held].filter((id) => authority.has(id) && !requestedIds.has(id));

		if (added.length > 0) {
			await tx.insert(domainLabel).values(
				added.map((labelId) => ({
					pattern: input.pattern,
					labelId,
					assertedBy: input.tokenId
				}))
			);
		}

		if (removed.length > 0) {
			await tx
				.delete(domainLabel)
				.where(
					and(eq(domainLabel.pattern, input.pattern), inArray(domainLabel.labelId, removed))
				);
		}

		return { added, removed };
	});

	const keyOf = new Map([...known].map(([key, id]) => [id, key]));

	// One event per transition, outside the transaction in the shape
	// `admin/actions.ts` uses. A pattern is company data and belongs in `meta`;
	// nothing personal reaches it (spec §8.1).
	for (const labelId of changes.added) {
		await recordEvent(db, {
			action: 'api.fact.asserted',
			actor: { type: 'api-token', id: input.tokenId },
			subjectType: 'domain_label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: keyOf.get(labelId) }
		});
	}

	for (const labelId of changes.removed) {
		await recordEvent(db, {
			action: 'api.fact.retracted',
			actor: { type: 'api-token', id: input.tokenId },
			subjectType: 'domain_label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: keyOf.get(labelId) }
		});
	}

	return readFacts(db, input.pattern);
}

/**
 * The staff lever (spec §9). Staff may delete a fact but not create one:
 * deleting is narrowing, so it does not breach "staff do not assert facts", and
 * without it a decommissioned integration's facts stand forever with no way to
 * issue a retracting PUT.
 *
 * Returns false when nothing was deleted, and records nothing in that case: the
 * log forbids DELETE, so an event describing a deletion that did not happen is
 * permanent.
 */
export async function deleteFact(
	db: Db,
	input: { id: string; staffId: string }
): Promise<boolean> {
	const deleted = await db
		.delete(domainLabel)
		.where(eq(domainLabel.id, input.id))
		.returning({ pattern: domainLabel.pattern, labelId: domainLabel.labelId });

	const row = deleted[0];
	if (!row) return false;

	await recordEvent(db, {
		action: 'api.fact.deleted',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'domain_label',
		subjectId: input.id,
		meta: { pattern: row.pattern }
	});

	return true;
}
```

**Note on `subjectId`.** It is the `label.id`, not the `domain_label.id`, for the two token events —
the assertion's subject is "this label on this pattern", and the pattern is in `meta`. `deleteFact`
uses the `domain_label.id` because that is the row a staff member acted on and it is what the admin
form submits. Keep both as written; the tests above pin them.

- [ ] **Step 4: Run and watch it pass**

Run: `pnpm test:integration tests/integration/facts.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Prove the authority bound discriminates**

Temporarily change `removed` to drop the `authority.has(id)` term. Re-run. Expected: "leaves a label
outside the token authority standing" fails. Restore and re-run to green.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/server/api/facts.ts tests/integration/facts.test.ts
git commit -m "feat(api): the declarative fact assert, bounded by the token's authority"
```

---

## Task 8: `verify.ts` reads the domain's labels, and records what was filtered

**Files:**

- Modify: `src/lib/server/access/verify.ts`
- Test: `tests/integration/rule-label-decision.test.ts` (extend)

**Interfaces:**

- Consumes: `labelIdsForDomain`, `decideFromRules`'s third parameter, `RuleDecision.labelFiltered`.
- Produces: nothing new. Removes the `TASK 8` marker left in Task 3.

- [ ] **Step 1: Extend the `seedRule` fixture**

`tests/setup/fixtures.ts` — `seedRule` cannot express a label requirement, and three cases below
need one:

```ts
export async function seedRule(
	db: Db,
	input: {
		pattern: string;
		action?: string;
		priority?: number;
		tiers?: readonly string[];
		requiredLabelId?: string;
	}
): Promise<string> {
	const [row] = await db
		.insert(accessRule)
		.values({
			pattern: input.pattern,
			action: input.action ?? 'auto_approve',
			priority: input.priority ?? 100,
			requiredLabelId: input.requiredLabelId ?? null
		})
		.returning({ id: accessRule.id });

	if (input.tiers) await setRuleTiers(db, row!.id, input.tiers);

	return row!.id;
}
```

- [ ] **Step 2: Write the failing test**

Append to `tests/integration/rule-label-decision.test.ts`. The setup mirrors
`tests/integration/access-verify.test.ts` — read that file's `submitFrom`/`verify` helpers and its
`beforeEach` cleanup before writing this, because the rule table is shared state every case there
resets.

```ts
import { desc } from 'drizzle-orm';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { assertFacts } from '../../src/lib/server/api/facts';
import { createToken } from '../../src/lib/server/api/tokens';
import { createLabel } from '../../src/lib/server/access/labels';
import { seedRule, seedStaff } from '../setup/fixtures';
import {
	accessGrant,
	accessRequest,
	accessRule,
	auditEvent,
	document as documentTable,
	documentCategory
} from '../../src/lib/server/db/schema';

/**
 * A domain, a label, a `facts:write` token scoped to it, and an auto_approve
 * rule that requires it. Everything a §6 case needs except the fact itself,
 * which is what each case varies.
 */
async function labelledDomain() {
	const suffix = randomUUID().slice(0, 8);
	const domain = `d${suffix}.example`;
	const key = `customer-${suffix}`;

	const labelId = await createLabel(db, { key, description: null });
	const { id: tokenId } = await createToken(db, {
		name: 'crm',
		capabilities: ['facts:write'],
		expiresAt: null,
		staffId: await seedStaff(db),
		labelIds: [labelId]
	});
	const ruleId = await seedRule(db, {
		pattern: domain,
		priority: 10,
		tiers: ['request'],
		requiredLabelId: labelId
	});

	return { domain, key, labelId, tokenId, ruleId };
}

async function submitFrom(domain: string) {
	return submitRequest(db, {
		email: `person-${randomUUID()}@${domain}`,
		name: 'A Person',
		company: 'Acme',
		justification: null,
		documentIds: [docId],
		tiers: [],
		locale: 'de',
		linkTtlMinutes: 60
	});
}

function verify(token: string) {
	return verifyRequest(db, {
		token,
		ip: null,
		ua: null,
		locale: 'de',
		grantTtlDays: 30,
		staffNotification: null
	});
}

/** The decision event for a request, which is the last row about it. */
async function decisionMeta(requestId: string): Promise<Record<string, unknown> | null> {
	const [event] = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'access_request'), eq(auditEvent.subjectId, requestId)))
		.orderBy(desc(auditEvent.seq))
		.limit(1);

	return (event?.meta as Record<string, unknown>) ?? null;
}

describe('verification reads the domain labels (spec §6)', () => {
	it('auto-approves when the rule label is asserted', async () => {
		const { domain, key, tokenId } = await labelledDomain();
		await assertFacts(db, { tokenId, pattern: domain, labelKeys: [key] });

		const { requestId, magicLinkToken } = await submitFrom(domain);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('approved');
		expect(
			await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
		).toHaveLength(1);
	});

	// The negative that matters: the same rule, the same domain, no fact. It
	// must not approve, and the log must say why — otherwise an operator
	// debugging "the customer rule didn't fire" sees an ordinary `review`.
	it('falls through to review without the label, and names the filtered rule', async () => {
		const { domain, ruleId } = await labelledDomain();

		const { requestId, magicLinkToken } = await submitFrom(domain);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('pending');
		expect(await decisionMeta(requestId)).toMatchObject({
			ruleId: null,
			labelFiltered: [ruleId]
		});
	});

	// Spec §6.2 through the real decision path, not just the pure function: a
	// retraction must never be the thing that widens access.
	it('sends a request to a human when a refusal was filtered out', async () => {
		const { domain, labelId } = await labelledDomain();
		const denyId = await seedRule(db, {
			pattern: domain,
			action: 'deny',
			priority: 1,
			requiredLabelId: labelId
		});

		const { requestId, magicLinkToken } = await submitFrom(domain);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('pending');
		expect(await decisionMeta(requestId)).toMatchObject({ labelFiltered: [denyId] });
	});

	// Every rule written before D2 carries no requirement, and none of them may
	// change behaviour. This is the regression that says so.
	it('is unchanged for an unconditional rule', async () => {
		const domain = `plain${randomUUID().slice(0, 8)}.example`;
		const ruleId = await seedRule(db, { pattern: domain, priority: 10, tiers: ['request'] });

		const { requestId, magicLinkToken } = await submitFrom(domain);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('approved');
		expect(
			await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
		).toHaveLength(1);

		// No `labelFiltered` key at all, not an empty array: the spread in
		// verify.ts omits it, and a rule set using no labels must serialise
		// exactly as it did before D2.
		const meta = await decisionMeta(requestId);
		expect(meta).toMatchObject({ ruleId });
		expect(meta).not.toHaveProperty('labelFiltered');
	});
});
```

The file needs the `docId` fixture (a `request`-tier document, minted in `beforeAll`) and the
`beforeEach` cleanup that `access-verify.test.ts` uses — `access_rule` is shared state every case in
both files mutates. Copy both, and keep the comment explaining why the deletes are ordered children
first.

- [ ] **Step 3: Run and watch it fail**

Run: `pnpm test:integration tests/integration/rule-label-decision.test.ts`
Expected: FAIL — the first case reaches `pending`, because Task 3 left `[]` in place.

- [ ] **Step 4: Wire it**

In `src/lib/server/access/verify.ts`, add `requiredLabelId` to the rule projection:

```ts
		const rules = await tx
			.select({
				id: accessRule.id,
				pattern: accessRule.pattern,
				action: accessRule.action,
				priority: accessRule.priority,
				requiredLabelId: accessRule.requiredLabelId
			})
			.from(accessRule);
```

Read the labels and pass them, replacing the Task 3 marker:

```ts
		const domain = domainOf(requester.email);

		// Read once, here, and nowhere else on any path that follows a recorded
		// decision (spec §5.4). `domainIsRuleMatched` is deliberately blind to
		// this — see its docstring and spec §5.6.
		const assertedLabelIds = await labelIdsForDomain(tx, domain);

		const decision = decideFromRules(
			rules.map((rule) => ({
				...rule,
				action: rule.action as AccessRuleAction,
				tiers: (tiersByRule.get(rule.id) ?? []).map((row) => row.tier as ScopeTier)
			})),
			domain,
			assertedLabelIds
		);
```

Replace the remaining `domainOf(requester.email)` calls in this function with `domain`.

Extend the event's `meta` (spec §6.4), following the `blockedBy` spread precedent exactly:

```ts
			// `labelFiltered` names the higher-priority rules a missing label took
			// out of the running. Without it an operator debugging "why didn't the
			// customer rule fire?" sees an ordinary `review` and nothing else —
			// `ruleId` names the rule that won, and a silent non-approval is spec
			// §12.1's hardest failure to notice. Rule ids are configuration, not
			// personal data, so the audit invariant holds.
			meta: {
				ruleId: decision.ruleId,
				domain,
				grantId,
				...(blockedBy ? { blockedBy: 'requirement' } : {}),
				...(decision.labelFiltered.length > 0
					? { labelFiltered: decision.labelFiltered }
					: {})
			}
```

- [ ] **Step 5: Run and watch it pass**

Run: `pnpm test:integration && pnpm test:unit && pnpm check`
Expected: PASS. Grep for the Task 3 marker and confirm it is gone:

```bash
grep -rn "TASK 8" src/ && echo "MARKER STILL PRESENT" || echo "clean"
```

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/server/access/verify.ts tests/setup/fixtures.ts tests/integration/rule-label-decision.test.ts
git commit -m "feat(access): verification reads the domain's labels and records what they filtered"
```

---

## Task 9: `PUT` and `GET /api/v1/facts`

**Files:**

- Create: `src/routes/api/v1/facts/+server.ts`
- Test: covered by Task 12's e2e; the store is already covered by Task 7.

**Interfaces:**

- Consumes: `requireToken`, `API_HEADERS`, `assertFacts`, `readFacts`, `RULE_PATTERN`.
- Produces: the HTTP surface.

- [ ] **Step 1: Write the route**

```ts
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { RULE_PATTERN } from '$lib/server/access/rules';
import { API_HEADERS, requireToken } from '$lib/server/api/guard';
import { assertFacts, LabelNotPermitted, readFacts, UnknownLabel } from '$lib/server/api/facts';
import { getDb } from '$lib/server/db/instance';
import type { RequestHandler } from './$types';

/**
 * The pattern travels in the body, not a path segment (spec §5.2): a pattern
 * contains `*.`, and a path segment carrying it has to be percent-encoded by
 * every caller — in a place where getting it wrong yields a 404 that reads like
 * "no such domain" rather than "you encoded the wildcard wrong".
 *
 * `RULE_PATTERN` and not a looser shape: a fact whose pattern no rule could
 * ever be written against is a fact that can decide nothing (spec §5.1).
 */
const assertSchema = z.object({
	pattern: z.string().trim().toLowerCase().regex(RULE_PATTERN),
	labels: z.array(z.string().trim().toLowerCase()).max(50)
});

export const PUT: RequestHandler = async (event) => {
	const token = await requireToken(event, 'facts:write');

	const body = await event.request.json().catch(() => null);
	const parsed = assertSchema.safeParse(body);
	if (!parsed.success) error(400, 'invalid body');

	const db = getDb();

	try {
		const result = await assertFacts(db, {
			tokenId: token.id,
			pattern: parsed.data.pattern,
			labelKeys: parsed.data.labels
		});

		// The full resulting set, including labels this token does not control
		// (spec §5.3), so a caller can see what it did not change.
		return json(result, { headers: API_HEADERS });
	} catch (cause) {
		// 422 and not 400: the body is well-formed and the request is
		// understood — it names a label that does not exist, or one this
		// credential may not assert. Both name the key, because a caller that
		// cannot tell which label was refused cannot fix its configuration.
		if (cause instanceof UnknownLabel) error(422, `unknown label: ${cause.key}`);
		if (cause instanceof LabelNotPermitted) error(422, `label not permitted: ${cause.key}`);
		throw cause;
	}
};

/**
 * Guarded by `facts:write` because there is no `facts:read`: the capability set
 * is closed at two (spec §3.4) and a reader of facts is the same integration
 * that writes them. A third capability would be a published interface change
 * for one route.
 */
export const GET: RequestHandler = async (event) => {
	await requireToken(event, 'facts:write');

	const pattern = event.url.searchParams.get('pattern')?.trim().toLowerCase() ?? '';
	if (!RULE_PATTERN.test(pattern)) error(400, 'invalid pattern');

	return json(await readFacts(getDb(), pattern), { headers: API_HEADERS });
};
```

- [ ] **Step 2: Check it compiles and the lazy singleton holds**

Run: `pnpm check && env -i PATH="$PATH" pnpm build`
Expected: 0 errors; the build exits 0 with no environment.

- [ ] **Step 3: Commit**

```bash
pnpm format
git add src/routes/api/v1/facts
git commit -m "feat(api): PUT and GET /api/v1/facts"
```

---

## Task 10: The labels admin surface

**Files:**

- Create: `src/routes/(admin)/admin/labels/+page.server.ts`, `+page.svelte`
- Modify: `src/lib/admin/sections.ts`, `messages/en.json`, `messages/de.json`

**Interfaces:**

- Consumes: `listLabels`, `createLabel`, `deleteLabel`, `labelSchema`, `LabelInUse`,
  `requireAdminRole`.
- Produces: `/admin/labels`.

**Admin only.** A label is what a rule keys on, so creating one is editing the shape of the access
policy — the same reason `/admin/tokens` and `/admin/settings/integrations` are admin-only.

- [ ] **Step 1: Write the page server**

```ts
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '$lib/server/admin/guard';
import {
	createLabel,
	deleteLabel,
	labelSchema,
	LabelInUse,
	listLabels
} from '$lib/server/access/labels';
import { recordEvent } from '$lib/server/audit';
import { duplicateFail } from '$lib/server/admin/actions';
import { getDb } from '$lib/server/db/instance';
import { clientIp } from '$lib/server/http/client-ip';
import type { Actions, PageServerLoad } from './$types';

// Admin only, not approver: a label is what an access rule keys on, so creating
// one edits the shape of the policy rather than working a queue.
const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdminRole(locals, MESSAGE);

	return { labels: await listLabels(getDb()) };
};

export const actions: Actions = {
	create: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await event.request.formData();
		const parsed = labelSchema.safeParse({
			key: form.get('key'),
			description: form.get('description') ?? ''
		});

		if (!parsed.success) {
			return fail(400, { field: String(parsed.error.issues[0]?.path[0] ?? 'key') });
		}

		const db = getDb();

		let id: string;
		try {
			id = await createLabel(db, parsed.data);
		} catch (cause) {
			return duplicateFail(cause, 'key');
		}

		await recordEvent(db, {
			action: 'label.created',
			actor: { type: 'staff', id: staff.id },
			subjectType: 'label',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { key: parsed.data.key }
		});

		return { created: true };
	},

	delete: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await event.request.formData();
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail(400, { field: 'id' });

		const db = getDb();

		try {
			await deleteLabel(db, parsed.data);
		} catch (cause) {
			// The same shape a group in use uses: 409, and the form says why.
			if (cause instanceof LabelInUse) return fail(409, { field: 'label', message: 'in_use' });
			throw cause;
		}

		await recordEvent(db, {
			action: 'label.deleted',
			actor: { type: 'staff', id: staff.id },
			subjectType: 'label',
			subjectId: parsed.data,
			ip: clientIp(event) ?? undefined
		});

		return { deleted: true };
	}
};
```

- [ ] **Step 2: Write the page**

Follow `src/routes/(admin)/admin/groups/+page.svelte` for the table-plus-create-form shape and
`DataTable` usage. Columns: `key`, `description`, `created`, and a delete button per row. The
`in_use` failure renders `m.admin_label_in_use()` next to the table.

Required `data-testid`s, used by Task 12's e2e: `label-key`, `label-description`, `label-create`,
`label-row-<key>`, `label-delete-<key>`.

- [ ] **Step 3: Add the nav entry**

In `src/lib/admin/sections.ts`, directly above the tokens entry:

```ts
	// Admin only, for the reason the route's own guard gives: a label is what an
	// access rule keys on (spec §4).
	{ path: '/admin/labels', label: () => m.nav_labels(), role: 'admin' },
```

- [ ] **Step 4: Add the message keys**

| Key                       | `en`                                                                                                    | `de`                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `nav_labels`              | `Labels`                                                                                                  | `Labels`                                                                                                        |
| `admin_labels_intro`      | `Labels are what an external system may assert about a domain, and what an access rule can require. Only labels created here can be asserted.` | `Labels sind das, was ein externes System über eine Domain aussagen darf und was eine Zugriffsregel verlangen kann. Nur hier angelegte Labels können gesetzt werden.` |
| `admin_labels_empty`      | `No labels yet.`                                                                                          | `Noch keine Labels.`                                                                                            |
| `admin_label_key`         | `Key`                                                                                                     | `Schlüssel`                                                                                                     |
| `admin_label_key_hint`    | `Lowercase letters, digits, hyphens and underscores. This is what the API sends.`                          | `Kleinbuchstaben, Ziffern, Bindestriche und Unterstriche. Genau das sendet die API.`                             |
| `admin_label_description` | `Description`                                                                                             | `Beschreibung`                                                                                                  |
| `admin_label_in_use`      | `An access rule still requires this label. Change the rule first.`                                        | `Eine Zugriffsregel verlangt dieses Label noch. Ändern Sie zuerst die Regel.`                                    |

- [ ] **Step 5: Run the gate**

Run: `pnpm check && pnpm lint`
Expected: 0 errors, lint clean. Missing message keys fail `pnpm check`.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add "src/routes/(admin)/admin/labels" src/lib/admin/sections.ts messages
git commit -m "feat(admin): create, list and delete labels"
```

---

## Task 11: The facts admin surface, and the rule form's label requirement

**Files:**

- Create: `src/routes/(admin)/admin/facts/+page.server.ts`, `+page.svelte`
- Modify: `src/lib/server/access/rules.ts`, `src/routes/(admin)/admin/rules/new/+page.server.ts`,
  `src/routes/(admin)/admin/rules/[id]/+page.server.ts`, the rules `+page.svelte` files,
  `src/lib/admin/sections.ts`, `messages/*.json`

**Interfaces:**

- Consumes: `patternsOverlap`, `deleteFact`, `listLabels`, `AdminRuleRow`.
- Produces: `/admin/facts`; `ruleSchema` gains `requiredLabelId: string | null`.

- [ ] **Step 1: Extend `ruleSchema` and the rule row**

In `src/lib/server/access/rules.ts`:

```ts
	// An empty select means "no requirement", which is not the same as an
	// invalid uuid — the form posts '' and this is where it becomes null.
	requiredLabelId: z
		.string()
		.trim()
		.transform((value) => value || null)
		.nullable()
		.refine((value) => value === null || z.string().uuid().safeParse(value).success, 'invalid label'),
```

Add `requiredLabelId: string | null` to `AdminRuleRow` (it comes from `select()` already, so
`toAdminRow`'s spread carries it), and pass it in `createRule` and `updateRule`'s `values`/`set`.

Both rule route `load`s return `labels: await listLabels(getDb())`; both actions add
`requiredLabelId: form.get('requiredLabelId') ?? ''` to the `safeParse` input; both `+page.svelte`
render a `<select name="requiredLabelId">` with an empty first option and one option per label,
`data-testid="rule-required-label"`.

**The audit event needs nothing new** — `meta: { ...parsed.data }` already spreads the whole rule.
Task 12's snapshot test must gain `requiredLabelId` on the approved list, which is exactly the
deliberate two-line change §12.4 asks for.

- [ ] **Step 2: Write the facts page server**

```ts
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '$lib/server/admin/guard';
import { deleteFact } from '$lib/server/api/facts';
import { patternsOverlap } from '$lib/server/access/rules';
import { apiToken, accessRule, domainLabel, label } from '$lib/server/db/schema';
import { getDb } from '$lib/server/db/instance';
import { asc, eq, isNotNull } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';

// Admin only: this page names which external system vouched for which domain,
// and its delete is the lever for a compromised integration (spec §9).
const MESSAGE = 'Facts are restricted to administrators.';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdminRole(locals, MESSAGE);

	const db = getDb();

	const facts = await db
		.select({
			id: domainLabel.id,
			pattern: domainLabel.pattern,
			labelId: domainLabel.labelId,
			labelKey: label.key,
			assertedAt: domainLabel.assertedAt,
			tokenName: apiToken.name
		})
		.from(domainLabel)
		.innerJoin(label, eq(label.id, domainLabel.labelId))
		.innerJoin(apiToken, eq(apiToken.id, domainLabel.assertedBy))
		.orderBy(asc(domainLabel.pattern), asc(label.key));

	// Every rule that requires a label, so each fact can be asked whether any
	// rule could ever consume it.
	const gated = await db
		.select({ pattern: accessRule.pattern, requiredLabelId: accessRule.requiredLabelId })
		.from(accessRule)
		.where(isNotNull(accessRule.requiredLabelId));

	return {
		facts: facts.map((fact) => ({
			...fact,
			// Spec §9 and §12.1's fourth cost: the operator writes the rule for
			// `acme.example`, the CRM asserts `*.acme.example`, and because a bare
			// domain does not match its own wildcard, auto-approval silently never
			// fires. Nothing reports it — the request just goes to review, which
			// is also the correct behaviour for a domain nobody labelled. Caught
			// here at entry rather than discovered at decision time, which is the
			// same discipline `RULE_PATTERN` applies to a rule.
			satisfiesNoRule: !gated.some(
				(rule) =>
					rule.requiredLabelId === fact.labelId && patternsOverlap(rule.pattern, fact.pattern)
			)
		}))
	};
};

export const actions: Actions = {
	delete: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await event.request.formData();
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail(400, { field: 'id' });

		// `deleteFact` records the event itself, and only for a row that existed.
		await deleteFact(getDb(), { id: parsed.data, staffId: staff.id });

		return { deleted: true };
	}
};
```

- [ ] **Step 3: Write the facts page**

A `DataTable` with columns `pattern`, `label`, `assertedBy`, `assertedAt`, and a delete button.
A row with `satisfiesNoRule` renders `m.admin_fact_no_rule()` as a warning next to the pattern.
Staff may delete and may **not** create — there is no create form on this page, and the intro says
why.

Required `data-testid`s: `fact-row-<id>`, `fact-delete-<id>`, `fact-warning-<id>`.

- [ ] **Step 4: Nav entry and messages**

`{ path: '/admin/facts', label: () => m.nav_facts(), role: 'admin' },` directly below the labels
entry.

| Key                       | `en`                                                                                                                | `de`                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `nav_facts`               | `Facts`                                                                                                               | `Fakten`                                                                                                                       |
| `admin_facts_intro`       | `What external systems have asserted about domains. Facts are asserted by API tokens, never by staff — you can delete one, which narrows access.` | `Was externe Systeme über Domains ausgesagt haben. Fakten werden von API-Tokens gesetzt, nie von Mitarbeitenden — Sie können einen Fakt löschen, was den Zugriff einschränkt.` |
| `admin_facts_empty`       | `No facts asserted.`                                                                                                  | `Keine Fakten gesetzt.`                                                                                                        |
| `admin_fact_asserted_by`  | `Asserted by`                                                                                                         | `Gesetzt von`                                                                                                                  |
| `admin_fact_no_rule`      | `No access rule can use this. Check whether the rule and the fact use the same pattern — a bare domain does not match its own wildcard.` | `Keine Zugriffsregel kann das verwenden. Prüfen Sie, ob Regel und Fakt dasselbe Muster verwenden — eine Domain ohne Präfix passt nicht auf ihre eigene Wildcard.` |
| `admin_rule_label`        | `Required label`                                                                                                      | `Erforderliches Label`                                                                                                         |
| `admin_rule_label_hint`   | `Optional. The rule applies only while this label is asserted for the domain.`                                        | `Optional. Die Regel gilt nur, solange dieses Label für die Domain gesetzt ist.`                                                |
| `admin_rule_label_none`   | `No requirement`                                                                                                      | `Keine Bedingung`                                                                                                              |

- [ ] **Step 5: Run the gate**

Run: `pnpm check && pnpm lint && pnpm test:unit && pnpm test:integration`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add "src/routes/(admin)/admin/facts" "src/routes/(admin)/admin/rules" src/lib/server/access/rules.ts src/lib/admin/sections.ts messages
git commit -m "feat(admin): the facts view, its dead-fact warning, and a rule's label requirement"
```

---

## Task 12: The `meta` key snapshot, and the CRM journey end to end

**Files:**

- Create: `tests/unit/audit-meta-keys.test.ts`, `tests/e2e/facts.spec.ts`

**Interfaces:**

- Consumes: nothing from earlier tasks at the type level; both tests read source and drive HTTP.
- Produces: nothing.

**Why the snapshot exists.** Spec §12.4: §7.2's whole argument is that a personal column added later
is withheld **by construction**, and `meta` inverts it — a key added to any `recordEvent` call site
is published by construction. The invariant protecting it is a convention with no type, no test and
no trigger. Freezing `meta` per action is deferred; this is the cheap guard that makes adding a key
a deliberate two-line change.

- [ ] **Step 1: Write the snapshot test**

`tests/unit/audit-meta-keys.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every key any `recordEvent` call site may publish in `meta`.
 *
 * `meta` is a published shape (inbound API spec §12.4): `activity:read` serves
 * it verbatim, so a key added anywhere in the tree becomes part of the public
 * interface the moment it is written. This list is the approval. Adding a key
 * is two lines — the call site and this array — and that is the point.
 *
 * A key here must carry no personal data. The audit log's invariant is that
 * requester personal data appears only in `ip`, `ua` and `actor_id`; a domain
 * or a pattern is company data and is allowed.
 */
const APPROVED = [
	'blockedBy',
	'capabilities',
	'domain',
	'grantId',
	'key',
	'label',
	'labelFiltered',
	'labelIds',
	'name',
	'pattern',
	'priority',
	'requiredLabelId',
	'ruleId',
	'tiers'
	// …extend from the failure message on first run; every existing call site's
	// keys belong here, and the point of the first run is to enumerate them.
];

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return path.endsWith('.ts') || path.endsWith('.svelte') ? [path] : [];
	});
}

/**
 * Every identifier used as an object key inside a `meta:` object literal.
 *
 * Brace-matched rather than regexed line by line: the literals here span lines
 * and carry conditional spreads (`...(blockedBy ? { blockedBy: … } : {})`),
 * and a key hidden inside a ternary is published exactly like any other.
 */
function metaKeys(source: string): string[] {
	const keys: string[] = [];

	for (let index = source.indexOf('meta: {'); index !== -1; index = source.indexOf('meta: {', index + 1)) {
		let depth = 0;
		let end = index + 'meta: '.length;

		for (; end < source.length; end++) {
			if (source[end] === '{') depth++;
			else if (source[end] === '}' && --depth === 0) break;
		}

		const block = source.slice(index, end);
		for (const match of block.matchAll(/\b([a-zA-Z_][A-Za-z0-9_]*)\s*:/g)) {
			if (match[1] !== 'meta') keys.push(match[1]!);
		}
	}

	return keys;
}

describe('audit meta keys are an approved, published set', () => {
	it('publishes no key that is not approved', () => {
		const found = new Set<string>();

		for (const file of sourceFiles('src')) {
			const source = readFileSync(file, 'utf8');
			if (!source.includes('recordEvent')) continue;
			for (const key of metaKeys(source)) found.add(key);
		}

		// A scan that finds nothing is a broken scan, not a clean tree.
		expect(found.size).toBeGreaterThan(0);
		expect([...found].filter((key) => !APPROVED.includes(key))).toEqual([]);
	});
});
```

- [ ] **Step 2: Run it, and complete `APPROVED` from the failure**

Run: `pnpm test:unit tests/unit/audit-meta-keys.test.ts`
Expected: FAIL, listing the keys already written across the tree. Add every one of them to
`APPROVED` **after checking each carries no personal data.** If a key names an email address, a
person's name or a company name entered by a requester, stop — that is a live violation of the audit
invariant and a finding for the carry-over, not a line to add to the list.

- [ ] **Step 3: Run again**

Run: `pnpm test:unit tests/unit/audit-meta-keys.test.ts`
Expected: PASS.

- [ ] **Step 4: Write the e2e journey**

`tests/e2e/facts.spec.ts` — model the setup on `tests/e2e/api.spec.ts`'s `mintTokenViaAdmin` and on
`tests/e2e/nda-journey.spec.ts`'s request-and-verify flow.

```ts
test('a labelled domain auto-approves, and the same domain without the label does not', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);

	// 1. An operator creates the label.
	// 2. An operator writes an auto_approve rule for the domain requiring it.
	// 3. An operator mints a facts:write token scoped to that label.
	// 4. The CRM asserts the label:
	const asserted = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [labelKey] }
	});
	expect(asserted.status()).toBe(200);
	expect(await asserted.json()).toMatchObject({ pattern: domain, labels: [labelKey] });

	// 5. A requester from that domain submits and verifies by magic link.
	// 6. They land auto-approved.

	// The negative, which is the one that matters: retract the label and the
	// same journey reaches review instead (spec §6.1).
	const retracted = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [] }
	});
	expect(await retracted.json()).toMatchObject({ labels: [] });

	// 7. A second requester at that domain verifies and reaches `pending`.
});

test('refuses a label the token may not assert', async ({ page, request }) => {
	// A token scoped to one label naming another gets a 422 that names the key
	// (Ruling B), and the domain's set is unchanged.
	const response = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [otherKey] }
	});
	expect(response.status()).toBe(422);
});

test('refuses a facts call from an activity:read token', async ({ page, request }) => {
	const response = await request.put('/api/v1/facts', {
		headers: { authorization: `Bearer ${readOnlyToken}` },
		data: { pattern: 'acme.example', labels: [] }
	});
	expect(response.status()).toBe(403);
});
```

Fill in steps 1–3 and 5–7 by driving the real admin forms and the real request flow — a fixture that
inserts rows would not prove the surfaces work, which is the reason `mintTokenViaAdmin` exists.

- [ ] **Step 5: Run the full gate**

```bash
pnpm lint && pnpm check && pnpm build && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: all green. Record the counts — the carry-over needs them.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add tests/unit/audit-meta-keys.test.ts tests/e2e/facts.spec.ts
git commit -m "test: the approved meta-key set, and the CRM journey with its negative"
```

---

## Task 13: Documentation and the carry-over

**Files:**

- Modify: `docs/self-hosting.md`, `docs/superpowers/specs/2026-09-05-inbound-api-design.md`,
  `docs/superpowers/backlog.md`
- Create: `docs/superpowers/subsystem-d2-carryover.md`

- [ ] **Step 1: Extend `docs/self-hosting.md` §14**

Add, in the shape the existing §14 uses:

- **Labels and facts.** What a label is, that only an operator creates one, and that a token can
  assert only the labels it was minted with.
- **The label-gated rule.** An unmet `auto_approve` falls through to whatever is underneath it; an
  unmet `deny` sends the request to a human. Say why the two differ, in one sentence: a retraction
  must never widen access.
- **What a `facts:write` token can reach.** Spec §12.2, in operator language: it cannot reach a
  domain nobody wrote a rule for, because no rule pattern can match everything. And the two leaks
  that bound does not cover — no public-suffix awareness (`*.co.uk` is a valid pattern), and a fact
  outliving the token that asserted it, which is why the facts page has a delete.
- **The pattern trap.** `acme.example` and `*.acme.example` are different patterns and a bare domain
  does not match its own wildcard. The facts page warns; the warning is the thing to read.
- **What the acceptance path ignores.** A label-gated rule does not widen an NDA's domain scope
  (§5.6), which is a behaviour difference an operator using both features will otherwise meet by
  surprise.

- [ ] **Step 2: Correct the spec's §13 bullet, per Ruling A**

Replace the per-domain token scoping bullet with the decision and its date: reconsidered during D2's
planning on 2026-09-05, deferred again, with §12.2's containment and §5.3's label authority named as
what stands in its place. A bullet that says "reconsider in D2" after D2 has shipped is a bullet that
will be read as an open action forever.

- [ ] **Step 3: Write `docs/superpowers/subsystem-d2-carryover.md`**

In the shape `subsystem-d1-carryover.md` uses:

1. **The thing to read first:** why `domainIsRuleMatched` is label-blind, and what would break if
   somebody "fixed" the inconsistency by sharing the filter. That is the one change a future reader
   is most likely to make and most likely to regret.
2. **Rulings A and B**, with what they cost.
3. **Deviations from this plan**, whatever they turn out to be.
4. **Measurements:** final suite counts against D1's close (408 unit, 449 integration, 112 e2e), and
   how many tests D2 added.
5. **Defects and costs left standing.** Candidates known now: no public-suffix awareness in
   `RULE_PATTERN` (pre-exists D, now reachable by a token); `labelIdsForDomain` reads the whole
   `domain_label` table on the verification path; the `meta` snapshot is a source scan and not a
   type; a fact outliving its token.
6. **What a later reader does not have to rediscover.**

- [ ] **Step 4: Move the closed backlog items**

If Task 12's `meta` scan or Task 2's containment test closed anything in `docs/superpowers/backlog.md`,
move it to the `Done` section with the date and the commit rather than deleting it.

- [ ] **Step 5: Commit**

```bash
pnpm format
git add docs
git commit -m "docs(api): labels, facts, and what a facts:write token can reach"
```

---

## Self-Review

**Spec coverage.** §4 → Task 1's `label` table, Task 5's store (unknown key is never an implicit
create), Task 10's admin surface. §5.1 → Task 1's `domain_label`, with `RULE_PATTERN` reused at the
route in Task 9. §5.2 → Task 7's declarative `assertFacts` and Task 9's body-carried pattern. §5.3 →
Task 6's `api_token_label` and Task 7's authority bound in both directions, sharpened by Ruling B.
§5.4 → holds because §5.6 does; asserted by Task 4. §5.5 → Task 4 entire. §5.6 → Task 4's predicate
and its counterfactual at Step 5. §6 → Task 1's column and Task 3's filter. §6.1 → Task 3's
fall-through test. §6.2 → Task 3's deny degradation, plus the case that keeps a satisfied refusal
standing. §6.3 → nothing to build: `blanketNeedsAHuman` sits downstream of `decideFromRules` and
inherits the guard structurally; **verified in Task 8's gate rather than assumed**. §6.4 → Task 8's
`labelFiltered`. §8.1's three `api.fact.*` names → Task 7. §9's labels surface → Task 10; facts
surface and its warning → Task 11. §10's unit list → Tasks 2, 3, 4, 12; integration list → Tasks 1,
5, 6, 7, 8; e2e → Task 12. §12.2's containment test → Task 2. §12.4's snapshot → Task 12.

**Deliberately not built.** The company-cohort axis; per-domain token scoping (Ruling A); attribute
facts with predicates; per-request read evidence; public-suffix awareness in `RULE_PATTERN`; inbound
webhooks; freezing `meta` per action name. All are §13's, and Task 13 records the one that changed
status.

**Type consistency.** `RuleForMatching.requiredLabelId` is `string | null` in Task 3, selected as
`accessRule.requiredLabelId` in Tasks 4 and 8, and set from `ruleSchema` in Task 11 — all
`string | null`. `RuleDecision.labelFiltered` is `string[]` in Task 3 and spread into `meta` in Task
8. `labelIdsForDomain` returns `string[]` in Task 5 and is the third argument to `decideFromRules` in
Task 8. `labelsByKey` returns `Map<string, string>` (key → id) in Task 5 and is consumed that way in
Task 7. `createToken`'s `labelIds` is `string[]` in Task 6 and passed from the mint form's
`z.array(z.string().uuid())`. `tokenLabelIds` returns `string[]` in Task 6 and becomes a `Set` in
Task 7. `FactSet` is produced by `assertFacts` and `readFacts` in Task 7 and serialised unchanged by
Task 9.

**One ordering hazard, and it is deliberate.** Task 3 leaves `[]` at `verify.ts`'s call site with a
`TASK 8` marker, so the tree compiles and every existing test still passes between the two tasks.
Behaviour between them is fail-closed — every label-gated rule is filtered — but it is not what §6
asks for. Task 8 Step 4 greps for the marker; an executor stopping between Tasks 3 and 8 must not
ship.

**One place the plan is deliberately thin.** Tasks 10 and 11's `.svelte` files describe columns,
test ids and copy rather than quoting full markup, because the admin pages are near-identical to
`/admin/groups` and quoting a page of Svelte would invite divergence from a component
(`DataTable`) whose props the executor should read rather than infer.
