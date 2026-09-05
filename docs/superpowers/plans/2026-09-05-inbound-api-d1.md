# Subsystem D1 — Tokens and `activity:read` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the inbound API's read half — scoped bearer tokens, an authenticated
`GET /api/v1/activity` over the audit log, and the staff surface that mints and revokes tokens.

**Architecture:** A new authenticated route subtree at `src/routes/api/v1/`, deliberately separate
from the cookie-free public `/api`. Tokens are random, hashed at rest and resolved by an indexed
public `lookup` segment. Activity is read through the `(xmin, seq)` keyset under `currentHorizon` —
the same visibility bound subsystems A and B share — because `seq` alone is assigned at INSERT and
loses rows permanently. Redaction happens in the SQL projection, so personal columns never leave
Postgres.

**Tech Stack:** SvelteKit (adapter-node), Drizzle + postgres-js, Postgres 18, Vitest, Playwright.
No new runtime dependency: `node:crypto` covers hashing and random bytes, and the base32 encoder is
twelve lines in-tree.

**Spec:** `docs/superpowers/specs/2026-09-05-inbound-api-design.md`. D1 is §15's first stage and
covers §2, §3, §7, §8.1, §8.2 and the token half of §9. **D2 — labels, facts, the rule change and
§5.6's acceptance-path predicate — is a separate plan and nothing in it is built here.**

## Global Constraints

- **Formatting:** tabs, single quotes, no trailing commas, 100-column print width (`.prettierrc`).
  Run `pnpm format` before every commit.
- **Comments explain _why_,** naming the failure mode prevented or the spec section (`spec §7.1.1`).
  Match the surrounding density; do not restate the code.
- **No new dependency.** Not for base32, not for constant-time comparison, not for cursors.
- **Lazy singletons hold:** importing any module must not open a connection or require configured
  environment. `vite build` must succeed with an empty environment — CI proves it with `env -i`.
- **No route added here sets or reads a cookie.** `tests/e2e/security.spec.ts` asserts this
  permanently for public routes; D1 must not weaken it.
- **`/api/v1/**` is never locale-prefixed.** `hooks.ts`'s `reroute` must not be touched.
- **Action names are permanent once written.** D1 writes exactly two: `api_token.created` and
  `api_token.revoked`. Do not invent others.
- **The audit log's personal-data invariant:** requester personal data appears in `audit_event` only
  in `ip`, `ua` and `actor_id` — never in `meta`, never in `subject_id`. D1 both relies on this and
  makes it publicly visible; nothing here may write personal data into `meta`.
- **Migrations:** `pnpm db:generate`, then **read the generated SQL before committing** and keep
  `drizzle/meta/` consistent. There is no `db:push` and none may be added.

---

## File Structure

**Created:**

| File                                              | Responsibility                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| `src/lib/api-types.ts`                            | `API_CAPABILITIES` — shared by schema and admin UI                 |
| `src/lib/server/db/schema/api.ts`                 | `apiToken`, `apiTokenRead`                                         |
| `src/lib/server/api/token-format.ts`              | Pure: base32, mint, parse, digest. No database.                    |
| `src/lib/server/api/tokens.ts`                    | Store: create, list, revoke, resolve, touch                        |
| `src/lib/server/api/guard.ts`                     | `requireToken` — bearer, capability, rate limit                    |
| `src/lib/server/api/activity.ts`                  | Cursor codec and the `(xmin, seq)` window                          |
| `src/lib/server/api/reads.ts`                     | The `api_token_read` ledger upsert                                 |
| `src/routes/api/v1/activity/+server.ts`           | The endpoint                                                       |
| `src/routes/(admin)/admin/tokens/+page.server.ts` | List and revoke                                                    |
| `src/routes/(admin)/admin/tokens/+page.svelte`    | The table                                                          |
| `src/routes/(admin)/admin/tokens/new/+page.server.ts` | Mint; returns the token once                                   |
| `src/routes/(admin)/admin/tokens/new/+page.svelte`| The mint form and the one-time reveal                              |

**Modified:**

| File                                    | Change                                                     |
| --------------------------------------- | ---------------------------------------------------------- |
| `src/lib/server/audit/index.ts`         | `AuditActor` gains the `api-token` variant                 |
| `src/lib/server/db/schema/index.ts`     | Re-export the new tables                                   |
| `docs/self-hosting.md`                  | A new section: tokens, the API, and what it cannot evidence |

**Two modules, not one, for tokens.** `token-format.ts` is pure and unit-testable without a
database; `tokens.ts` needs one. Splitting them is what lets the format be tested exhaustively at
unit speed.

---

## Task 1: Schema and migration

**Files:**

- Create: `src/lib/api-types.ts`
- Create: `src/lib/server/db/schema/api.ts`
- Modify: `src/lib/server/db/schema/index.ts`
- Create: `drizzle/0029_*.sql` (generated)
- Test: `tests/integration/api-token-schema.test.ts`

**Interfaces:**

- Consumes: nothing.
- Produces: `API_CAPABILITIES`, `ApiCapability`, `apiToken`, `apiTokenRead`.

- [ ] **Step 1: Write the capability enum**

`src/lib/api-types.ts`:

```ts
/**
 * What a token may do. Two, and deliberately not more: these are the two things
 * the inbound API does (spec §3.4). Here rather than in `server/` because the
 * admin mint form renders one checkbox per capability, and a component may not
 * import a server module.
 */
export const API_CAPABILITIES = ['activity:read', 'facts:write'] as const;
export type ApiCapability = (typeof API_CAPABILITIES)[number];
```

`facts:write` is defined now and **unused until D2**. The enum is a CHECK constraint in the
migration below; adding a value later means an `ALTER`, and the value is already decided.

- [ ] **Step 2: Write the tables**

`src/lib/server/db/schema/api.ts`:

```ts
import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	date,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/**
 * An inbound API credential. `revoked_at` rather than a delete: audit rows carry
 * `api_token.id` as an actor for the life of the log, and the log forbids DELETE
 * precisely so history stays resolvable (spec §3.3).
 */
export const apiToken = pgTable(
	'api_token',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		name: text('name').notNull(),
		// The public segment of the token. Unique and indexed because it is what
		// verification looks up — without it, resolving a presented token means
		// hashing every row.
		lookup: text('lookup').notNull().unique(),
		// SHA-256 of the whole presented token, hex. The token itself is shown
		// once at creation and is not recoverable (spec §3.2).
		tokenHash: text('token_hash').notNull(),
		capabilities: text('capabilities').array().notNull(),
		createdBy: uuid('created_by')
			.notNull()
			.references(() => staffUser.id),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		// Coarsened to five minutes by the writer (spec §3.5): an uncoarsened
		// value makes every call an update to one hot row, so a polling consumer
		// serialises against itself.
		lastUsedAt: timestamp('last_used_at', { withTimezone: true })
	},
	(table) => [
		// Kept in sync with API_CAPABILITIES by hand — Drizzle cannot express a
		// check over an array's elements, and a token carrying an unknown
		// capability would be a credential nobody can reason about.
		check(
			'api_token_capabilities_check',
			sql`${table.capabilities} <@ ARRAY['activity:read', 'facts:write']::text[]`
		),
		// `cardinality`, not `array_length(…, 1)`: the latter returns NULL for an
		// empty array, a CHECK that evaluates to NULL passes, and the constraint
		// would silently admit the empty capability set it exists to refuse.
		check('api_token_capabilities_nonempty', sql`cardinality(${table.capabilities}) >= 1`)
	]
);

/**
 * Per-token, per-day evidence that a read happened and which rows it covered.
 *
 * Deliberately NOT the audit log (spec §8.2): `audit_event` forbids DELETE and
 * `retention.ts` does not sweep it, so a consumer polling every minute would
 * write permanent rows forever. This table is ordinary — deletable, sweepable —
 * because it is operational evidence about an integration, not a record of a
 * decision about a person.
 */
export const apiTokenRead = pgTable(
	'api_token_read',
	{
		tokenId: uuid('token_id')
			.notNull()
			.references(() => apiToken.id),
		day: date('day').notNull(),
		count: integer('count').notNull().default(0),
		// The seq span the token saw that day. Null when every call that day
		// returned an empty page.
		firstSeq: bigint('first_seq', { mode: 'bigint' }),
		lastSeq: bigint('last_seq', { mode: 'bigint' })
	},
	(table) => [primaryKey({ columns: [table.tokenId, table.day] })]
);
```

- [ ] **Step 3: Re-export from the schema barrel**

Add to `src/lib/server/db/schema/index.ts`, in the alphabetical position the file already uses:

```ts
export * from './api';
```

- [ ] **Step 4: Generate the migration and read it**

```sh
pnpm db:generate
```

Open the generated `drizzle/0029_*.sql`. Confirm by eye:

- `api_token.lookup` has a UNIQUE constraint.
- Both CHECK constraints are present and name the two capability values literally.
- `api_token_read` has a composite primary key on `(token_id, day)`.
- The foreign keys to `staff_user` and `api_token` exist.

If any is missing, fix `api.ts` and regenerate rather than hand-editing the SQL — the snapshot in
`drizzle/meta/` must stay consistent with it.

- [ ] **Step 5: Write the failing test**

`tests/integration/api-token-schema.test.ts`:

```ts
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { rejectionCause } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

async function staffId(db: Db): Promise<string> {
	const rows = (await db.execute(sql`
		INSERT INTO staff_user (oidc_sub, email, name, role)
		VALUES (
			${`sub-${crypto.randomUUID()}`},
			${`${crypto.randomUUID()}@example.test`},
			'Test Staff',
			'admin'
		)
		RETURNING id
	`)) as unknown as { id: string }[];
	return rows[0].id;
}

describe('api_token schema', () => {
	it('refuses a capability outside the known set', async () => {
		const createdBy = await staffId(db);

		const cause = await rejectionCause(
			db.insert(apiToken).values({
				name: 'bad',
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: ['documents:delete'],
				createdBy
			})
		);

		expect(cause).toContain('api_token_capabilities_check');
	});

	it('refuses a token with no capability at all', async () => {
		const createdBy = await staffId(db);

		const cause = await rejectionCause(
			db.insert(apiToken).values({
				name: 'empty',
				lookup: `l-${crypto.randomUUID()}`,
				tokenHash: 'x'.repeat(64),
				capabilities: [],
				createdBy
			})
		);

		expect(cause).toContain('api_token_capabilities_nonempty');
	});

	it('refuses two tokens sharing a lookup', async () => {
		const createdBy = await staffId(db);
		const lookup = `l-${crypto.randomUUID()}`;
		const row = {
			name: 'first',
			lookup,
			tokenHash: 'x'.repeat(64),
			capabilities: ['activity:read'],
			createdBy
		};

		await db.insert(apiToken).values(row);
		const cause = await rejectionCause(db.insert(apiToken).values({ ...row, name: 'second' }));

		expect(cause).toContain('api_token_lookup');
	});
});
```

`rejectionCause(query)` returns the rejection's message as a `string` and throws if the query
*succeeds* — so each of these three tests fails loudly if the constraint is missing rather than
passing vacuously. It is `tests/helpers/db.ts:11`; do not add a second copy.

- [ ] **Step 6: Run the test to verify it fails**

```sh
pnpm test:integration tests/integration/api-token-schema.test.ts
```

Expected: FAIL — `relation "api_token" does not exist`, because the suite migrates a fresh database
and the migration has not been committed to the folder yet. If it fails for any other reason, stop
and read the error: the schema is wrong, not the test.

- [ ] **Step 7: Run the test to verify it passes**

The migration generated in Step 4 is already in `drizzle/`, so re-running now picks it up:

```sh
pnpm test:integration tests/integration/api-token-schema.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 8: Commit**

```sh
pnpm format
git add src/lib/api-types.ts src/lib/server/db/schema drizzle tests/integration/api-token-schema.test.ts
git commit -m "feat(api): the api_token and api_token_read tables"
```

---

## Task 2: Token format — mint, parse, digest

**Files:**

- Create: `src/lib/server/api/token-format.ts`
- Test: `tests/unit/api-token-format.test.ts`

**Interfaces:**

- Consumes: `API_CAPABILITIES` (Task 1).
- Produces:
  - `mintToken(): { token: string; lookup: string; digest: string }`
  - `parseToken(presented: string): { lookup: string } | null`
  - `tokenDigest(presented: string): string`
  - `digestsMatch(a: string, b: string): boolean`

- [ ] **Step 1: Write the failing test**

`tests/unit/api-token-format.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import {
	digestsMatch,
	mintToken,
	parseToken,
	tokenDigest
} from '../../src/lib/server/api/token-format';

describe('token format', () => {
	it('mints a token whose lookup and digest describe it', () => {
		const { token, lookup, digest } = mintToken();

		expect(token).toMatch(/^tc_[A-Z2-7]{8}_[A-Z2-7]{52}$/);
		expect(parseToken(token)).toEqual({ lookup });
		expect(tokenDigest(token)).toBe(digest);
	});

	it('mints a different token every time', () => {
		const seen = new Set(Array.from({ length: 50 }, () => mintToken().token));
		expect(seen.size).toBe(50);
	});

	it('refuses anything that is not a well-formed token', () => {
		// Each of these reached `parseToken` in a real deployment's logs at some
		// point in some product's life: a header left as a placeholder, the
		// scheme not stripped, a truncated copy-paste, the wrong alphabet.
		for (const bad of [
			'',
			'tc_',
			'tc__',
			'Bearer tc_AAAAAAAA_' + 'A'.repeat(52),
			'tc_AAAAAAAA',
			'tc_AAAAAAA_' + 'A'.repeat(52), // lookup one char short
			'tc_AAAAAAAA_' + 'A'.repeat(51), // secret one char short
			'tc_aaaaaaaa_' + 'A'.repeat(52), // lowercase is not the alphabet
			'tc_AAAAAA01_' + 'A'.repeat(52), // 0 and 1 are not in base32
			'xx_AAAAAAAA_' + 'A'.repeat(52),
			'tc_AAAAAAAA_' + 'A'.repeat(52) + '_extra'
		]) {
			expect(parseToken(bad), bad).toBeNull();
		}
	});

	it('compares digests without leaking length or content', () => {
		const a = tokenDigest('one');
		const b = tokenDigest('two');

		expect(digestsMatch(a, a)).toBe(true);
		expect(digestsMatch(a, b)).toBe(false);
		// A stored value that is not a digest at all must not throw — a corrupted
		// row is a failed match, not a 500 on every request.
		expect(digestsMatch(a, 'not-a-digest')).toBe(false);
		expect(digestsMatch(a, '')).toBe(false);
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

```sh
pnpm test:unit tests/unit/api-token-format.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/api/token-format`.

- [ ] **Step 3: Write the implementation**

`src/lib/server/api/token-format.ts`:

```ts
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * RFC 4648 base32, no padding. Twelve lines rather than a dependency, and
 * base32 rather than base64url because `_` is the token's own delimiter and
 * base64url's alphabet contains it — a token would not survive its own parser.
 * The alphabet also has no case ambiguity, which matters for a credential
 * people copy out of a terminal.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Buffer): string {
	let bits = 0;
	let value = 0;
	let out = '';

	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];

	return out;
}

/**
 * `tc_<lookup>_<secret>` (spec §3.1). The fixed prefix is what lets a secret
 * scanner recognise a leaked credential in a repository or a log; `lookup` is
 * an identifier carrying no entropy budget, so that verification is one indexed
 * query rather than a scan that hashes every row.
 */
const TOKEN = /^tc_([A-Z2-7]{8})_[A-Z2-7]{52}$/;

export function mintToken(): { token: string; lookup: string; digest: string } {
	// 5 bytes → exactly 8 base32 characters; 32 bytes → exactly 52.
	const lookup = base32(randomBytes(5));
	const token = `tc_${lookup}_${base32(randomBytes(32))}`;

	return { token, lookup, digest: tokenDigest(token) };
}

export function parseToken(presented: string): { lookup: string } | null {
	const match = TOKEN.exec(presented);
	return match ? { lookup: match[1] } : null;
}

export function tokenDigest(presented: string): string {
	return createHash('sha256').update(presented).digest('hex');
}

/**
 * Constant-time over two hex digests. The guard before it is not a timing leak
 * worth caring about — both operands are SHA-256 in every real call, and a
 * value that is not is a corrupted row, which must be a failed match rather
 * than a throw on every request that presents a token.
 *
 * **Both operands are validated, not just the stored one.** `Buffer.from` in
 * hex mode truncates silently at the first invalid pair, so one malformed
 * argument yields a zero-length buffer against the other's 32 bytes and
 * `timingSafeEqual` throws on the length mismatch — the exact failure this
 * function exists to prevent, reachable by any caller that passes the two
 * arguments the other way round.
 */
export function digestsMatch(a: string, b: string): boolean {
	const hex = /^[0-9a-f]+$/;
	if (a.length !== b.length || !hex.test(a) || !hex.test(b)) return false;
	return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
```

- [ ] **Step 4: Run the test to verify it passes**

```sh
pnpm test:unit tests/unit/api-token-format.test.ts
```

Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```sh
pnpm format
git add src/lib/server/api/token-format.ts tests/unit/api-token-format.test.ts
git commit -m "feat(api): token format, hashing and constant-time comparison"
```

---

## Task 3: The token store, the actor variant, and the two audit events

**Files:**

- Create: `src/lib/server/api/tokens.ts`
- Modify: `src/lib/server/audit/index.ts` (the `AuditActor` union)
- Test: `tests/integration/api-tokens.test.ts`

**Interfaces:**

- Consumes: `mintToken`, `tokenDigest`, `digestsMatch`, `parseToken` (Task 2); `apiToken` (Task 1).
- Produces:
  - `createToken(db, input: { name, capabilities, expiresAt, staffId }): Promise<{ id: string; token: string }>`
  - `revokeToken(db, input: { id: string; staffId: string }): Promise<void>`
  - `listTokens(db): Promise<AdminTokenRow[]>`
  - `resolveToken(db, presented: string): Promise<ResolvedToken | null>`
  - `touchToken(db, id: string): Promise<void>`
  - `interface ResolvedToken { id: string; name: string; capabilities: ApiCapability[] }`

- [ ] **Step 1: Add the actor variant**

In `src/lib/server/audit/index.ts`, add to the `AuditActor` union, after the `subscriber` variant:

```ts
	// An inbound API token is neither `staff`, `requester` nor `system`, and
	// attributing a token-caused decision to `system` would make "who approved
	// this" unanswerable in precisely the case an auditor cares about (spec
	// §8.1). The id is always an `api_token.id`.
	//
	// D1 defines it and writes none: the read API publishes `actor.type` as a
	// closed set (spec §7.2), so the set is complete before the interface goes
	// public rather than gaining a value in D2 that consumers have not seen.
	| { type: 'api-token'; id: string }
```

- [ ] **Step 2: Write the failing test**

`tests/integration/api-tokens.test.ts`:

```ts
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import {
	createToken,
	resolveToken,
	revokeToken,
	touchToken
} from '../../src/lib/server/api/tokens';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

async function staffId(): Promise<string> {
	const rows = (await db.execute(sql`
		INSERT INTO staff_user (oidc_sub, email, name, role)
		VALUES (
			${`sub-${crypto.randomUUID()}`},
			${`${crypto.randomUUID()}@example.test`},
			'Test Staff',
			'admin'
		)
		RETURNING id
	`)) as unknown as { id: string }[];
	return rows[0].id;
}

describe('api tokens', () => {
	it('mints a token that resolves, and stores no copy of it', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'crm',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const resolved = await resolveToken(db, token);
		expect(resolved).toEqual({ id, name: 'crm', capabilities: ['activity:read'] });

		const [row] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(row.tokenHash).not.toContain(token);
		expect(JSON.stringify(row)).not.toContain(token.split('_')[2]);
	});

	it('records who minted it', async () => {
		const staff = await staffId();
		const { id } = await createToken(db, {
			name: 'audited',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const [event] = await queryEvents(db, { action: 'api_token.created', subjectId: id });
		expect(event.actorType).toBe('staff');
		expect(event.actorId).toBe(staff);
		// The credential never reaches the log, in any column.
		expect(JSON.stringify(event.meta)).not.toContain('tc_');
	});

	it('refuses a revoked token', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'doomed',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		expect(await resolveToken(db, token)).not.toBeNull();
		await revokeToken(db, { id, staffId: staff });
		expect(await resolveToken(db, token)).toBeNull();

		const [event] = await queryEvents(db, { action: 'api_token.revoked', subjectId: id });
		expect(event.actorId).toBe(staff);
	});

	it('refuses an expired token', async () => {
		const staff = await staffId();
		const { token } = await createToken(db, {
			name: 'stale',
			capabilities: ['activity:read'],
			expiresAt: new Date(Date.now() - 1000),
			staffId: staff
		});

		expect(await resolveToken(db, token)).toBeNull();
	});

	it('refuses a token whose secret is wrong but whose lookup is real', async () => {
		const staff = await staffId();
		const { token } = await createToken(db, {
			name: 'real',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		const [, lookup] = token.split('_');
		const forged = `tc_${lookup}_${'A'.repeat(52)}`;

		expect(await resolveToken(db, forged)).toBeNull();
	});

	it('coarsens last_used_at to five minutes', async () => {
		const staff = await staffId();
		const { id, token } = await createToken(db, {
			name: 'busy',
			capabilities: ['activity:read'],
			expiresAt: null,
			staffId: staff
		});

		await touchToken(db, id);
		const [first] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(first.lastUsedAt).not.toBeNull();

		await touchToken(db, id);
		const [second] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(second.lastUsedAt!.getTime()).toBe(first.lastUsedAt!.getTime());

		// Age the row past the window and the next touch does write.
		await db.execute(sql`
			UPDATE api_token SET last_used_at = now() - interval '6 minutes' WHERE id = ${id}
		`);
		await touchToken(db, id);
		const [third] = await db.select().from(apiToken).where(eq(apiToken.id, id));
		expect(third.lastUsedAt!.getTime()).toBeGreaterThan(second.lastUsedAt!.getTime());

		expect(await resolveToken(db, token)).not.toBeNull();
	});
});
```

- [ ] **Step 3: Run the test to verify it fails**

```sh
pnpm test:integration tests/integration/api-tokens.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/api/tokens`.

- [ ] **Step 4: Write the implementation**

`src/lib/server/api/tokens.ts`:

```ts
import { and, desc, eq, isNull, or, gt, sql } from 'drizzle-orm';
import { apiToken } from '../db/schema';
import { recordEvent } from '../audit';
import { digestsMatch, mintToken, parseToken, tokenDigest } from './token-format';
import type { ApiCapability } from '../../api-types';
import type { Db } from '../db';

export interface ResolvedToken {
	id: string;
	name: string;
	capabilities: ApiCapability[];
}

export interface AdminTokenRow {
	id: string;
	name: string;
	capabilities: ApiCapability[];
	createdAt: Date;
	expiresAt: Date | null;
	revokedAt: Date | null;
	lastUsedAt: Date | null;
}

/**
 * Returns the credential exactly once. Nothing stores it and no later call can
 * produce it again (spec §3.2) — a caller that loses it mints a new one.
 */
export async function createToken(
	db: Db,
	input: {
		name: string;
		capabilities: ApiCapability[];
		expiresAt: Date | null;
		staffId: string;
	}
): Promise<{ id: string; token: string }> {
	const { token, lookup, digest } = mintToken();

	const [row] = await db
		.insert(apiToken)
		.values({
			name: input.name,
			lookup,
			tokenHash: digest,
			capabilities: input.capabilities,
			createdBy: input.staffId,
			expiresAt: input.expiresAt
		})
		.returning({ id: apiToken.id });

	await recordEvent(db, {
		action: 'api_token.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: row.id,
		// The name and capabilities, never the credential or its digest: `meta`
		// is published by `activity:read` (spec §7.2).
		meta: { name: input.name, capabilities: input.capabilities }
	});

	return { id: row.id, token };
}

export async function revokeToken(
	db: Db,
	input: { id: string; staffId: string }
): Promise<void> {
	await db
		.update(apiToken)
		.set({ revokedAt: new Date() })
		.where(and(eq(apiToken.id, input.id), isNull(apiToken.revokedAt)));

	await recordEvent(db, {
		action: 'api_token.revoked',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'api_token',
		subjectId: input.id
	});
}

export async function listTokens(db: Db): Promise<AdminTokenRow[]> {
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

	return rows.map((row) => ({ ...row, capabilities: row.capabilities as ApiCapability[] }));
}

/**
 * Null for every rejection — unknown, forged, revoked or expired — because a
 * caller learns only that the credential did not work. Distinguishing "revoked"
 * from "never existed" tells an attacker which lookups are real.
 */
export async function resolveToken(db: Db, presented: string): Promise<ResolvedToken | null> {
	const parsed = parseToken(presented);
	if (!parsed) return null;

	const [row] = await db
		.select({
			id: apiToken.id,
			name: apiToken.name,
			capabilities: apiToken.capabilities,
			tokenHash: apiToken.tokenHash
		})
		.from(apiToken)
		.where(
			and(
				eq(apiToken.lookup, parsed.lookup),
				isNull(apiToken.revokedAt),
				or(isNull(apiToken.expiresAt), gt(apiToken.expiresAt, sql`now()`))
			)
		);

	// Hash unconditionally rather than after a null check, so an unknown lookup
	// and a wrong secret cost the same.
	const digest = tokenDigest(presented);
	if (!row || !digestsMatch(digest, row.tokenHash)) return null;

	return {
		id: row.id,
		name: row.name,
		capabilities: row.capabilities as ApiCapability[]
	};
}

/**
 * Coarsened to five minutes (spec §3.5). One statement with the window in the
 * predicate: a read-then-write would be two round trips and would still race.
 */
export async function touchToken(db: Db, id: string): Promise<void> {
	await db.execute(sql`
		UPDATE api_token
		SET last_used_at = now()
		WHERE id = ${id}
		  AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')
	`);
}
```

- [ ] **Step 5: Run the test to verify it passes**

```sh
pnpm test:integration tests/integration/api-tokens.test.ts
```

Expected: PASS, 6 tests.

- [ ] **Step 6: Run the whole unit suite**

The `AuditActor` union changed, and it is a discriminated union many call sites switch on.

```sh
pnpm check && pnpm test:unit
```

Expected: `svelte-check` 0 errors, unit suite green. A type error here means a `switch` over
`actor.type` somewhere is not exhaustive — fix the switch, do not widen the union.

- [ ] **Step 7: Commit**

```sh
pnpm format
git add src/lib/server/api/tokens.ts src/lib/server/audit/index.ts tests/integration/api-tokens.test.ts
git commit -m "feat(api): mint, revoke and resolve tokens; the api-token actor"
```

---

## Task 4: `requireToken` — the guard

**Files:**

- Create: `src/lib/server/api/guard.ts`
- Test: `tests/unit/api-guard.test.ts`

**Interfaces:**

- Consumes: `resolveToken`, `touchToken` (Task 3); `consumeRateLimit`, `rateLimitKey`
  (`src/lib/server/ratelimit.ts`, unchanged).
- Produces:
  - `bearerToken(header: string | null): string | null`
  - `requireToken(event, capability: ApiCapability): Promise<ResolvedToken>` — throws a SvelteKit
    `error()` on every failure.
  - `API_HEADERS` — the header block every `/api/v1` response carries.

- [ ] **Step 1: Write the failing test**

Only `bearerToken` and the header block are unit-testable without a database and a request; the
guard's rejection behaviour is covered end to end in Task 6.

`tests/unit/api-guard.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { API_HEADERS, bearerToken } from '../../src/lib/server/api/guard';

describe('bearer parsing', () => {
	it('takes the credential from a well-formed header', () => {
		expect(bearerToken('Bearer tc_ABC')).toBe('tc_ABC');
		// The scheme is case-insensitive per RFC 7235; the credential is not.
		expect(bearerToken('bearer tc_ABC')).toBe('tc_ABC');
	});

	it('refuses anything else', () => {
		for (const bad of [
			null,
			'',
			'tc_ABC',
			'Basic dXNlcjpwYXNz',
			'Bearer',
			'Bearer ',
			'Bearer a b',
			'BearerX tc_ABC'
		]) {
			expect(bearerToken(bad), String(bad)).toBeNull();
		}
	});
});

describe('response headers', () => {
	it('never caches', () => {
		// The portal's /api subtree is cacheable by design. An authenticated
		// subtree inheriting that would serve one caller's activity to another
		// through a shared cache (spec §2).
		expect(API_HEADERS['cache-control']).toBe('no-store');
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

```sh
pnpm test:unit tests/unit/api-guard.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/api/guard`.

- [ ] **Step 3: Write the implementation**

`src/lib/server/api/guard.ts`:

```ts
import { error } from '@sveltejs/kit';
import { getDb } from '../db';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { resolveToken, touchToken } from './tokens';
import type { ApiCapability } from '../../api-types';
import type { ResolvedToken } from './tokens';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Every `/api/v1` response carries these. `no-store` because the portal's
 * `/api` subtree is cacheable and an authenticated subtree must not inherit it
 * (spec §2).
 */
export const API_HEADERS: Record<string, string> = {
	'cache-control': 'no-store',
	'content-type': 'application/json'
};

/** `Bearer <credential>`, scheme case-insensitive, exactly one space, one token. */
export function bearerToken(header: string | null): string | null {
	if (!header) return null;

	const match = /^Bearer ([^ ]+)$/i.exec(header);
	return match ? match[1] : null;
}

const RATE_LIMIT = { limit: 120, windowSeconds: 60 };

/**
 * Resolves the presented credential, checks the capability and consumes a rate
 * limit slot. Throws on every failure and returns only for a call that may
 * proceed.
 *
 * Called from the handlers rather than from `hooks.server.ts` (spec §2.1):
 * `hooks` resolves `staff` and `requester` on every request, and a third
 * identity there would put a token lookup on the critical path of every public
 * page load for the benefit of two routes.
 */
export async function requireToken(
	event: RequestEvent,
	capability: ApiCapability
): Promise<ResolvedToken> {
	const presented = bearerToken(event.request.headers.get('authorization'));
	// 401 with no detail: "malformed" and "unknown" are the same answer to a
	// caller, and separating them tells an attacker which lookups are real.
	if (!presented) throw error(401, 'unauthorized');

	const db = getDb();
	const token = await resolveToken(db, presented);
	if (!token) throw error(401, 'unauthorized');

	// 403 rather than 401: the credential is good and the answer will not change
	// by presenting it again, which is what the two statuses are for.
	if (!token.capabilities.includes(capability)) throw error(403, 'forbidden');

	const limit = await consumeRateLimit(db, {
		key: rateLimitKey('api', token.id),
		...RATE_LIMIT
	});
	if (!limit.allowed) {
		throw error(429, `rate limited; retry after ${limit.retryAfterSeconds}s`);
	}

	await touchToken(db, token.id);

	return token;
}
```

- [ ] **Step 4: Run the test to verify it passes**

```sh
pnpm test:unit tests/unit/api-guard.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```sh
pnpm format
git add src/lib/server/api/guard.ts tests/unit/api-guard.test.ts
git commit -m "feat(api): the bearer guard, capability check and rate limit"
```

---

## Task 5: The activity window — cursor and the `(xmin, seq)` keyset

This is the correctness core of D1. Read spec §7.1.1 before starting.

**Files:**

- Create: `src/lib/server/api/activity.ts`
- Test: `tests/unit/api-cursor.test.ts`
- Test: `tests/integration/api-activity.test.ts`

**Interfaces:**

- Consumes: `currentHorizon` from `src/lib/server/audit/index.ts`.
- Produces:
  - `encodeCursor(c: { xmin: bigint; seq: bigint }): string`
  - `decodeCursor(raw: string | null): { xmin: bigint; seq: bigint } | null`
  - `readActivity(db, input: { cursor, action, limit }): Promise<ActivityPage>`
  - `interface ActivityRow { seq: string; at: string; action: string; actorType: string; subjectType: string | null; subjectId: string | null; requestId: string | null; meta: unknown }`
  - `interface ActivityPage { events: ActivityRow[]; cursor: string | null }`

- [ ] **Step 1: Write the failing cursor test**

`tests/unit/api-cursor.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/lib/server/api/activity';

describe('activity cursor', () => {
	it('round-trips a position', () => {
		const position = { xmin: 123456789n, seq: 42n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('round-trips values above 2^53', () => {
		// xmin is epoch-extended xid8 and seq is bigserial: both outrun a JS
		// number, which is why they are bigint everywhere in this module.
		const position = { xmin: 9007199254740993n, seq: 9007199254740995n };
		expect(decodeCursor(encodeCursor(position))).toEqual(position);
	});

	it('is null for a missing cursor, which is the first page', () => {
		expect(decodeCursor(null)).toBeNull();
		expect(decodeCursor('')).toBeNull();
	});

	it('refuses a cursor a caller made up', () => {
		// Opaque means a caller cannot construct one (spec §7.1.1). Every one of
		// these must be refused rather than coerced into a position.
		for (const bad of [
			'42',
			'not-base64',
			Buffer.from('42').toString('base64url'),
			Buffer.from('a:b').toString('base64url'),
			Buffer.from('-1:5').toString('base64url'),
			Buffer.from('1:2:3').toString('base64url'),
			Buffer.from('1.5:2').toString('base64url'),
			Buffer.from(':').toString('base64url')
		]) {
			expect(decodeCursor(bad), bad).toBeNull();
		}
	});
});
```

**Note the deliberate ambiguity this creates and accepts:** a malformed cursor and an absent cursor
both yield `null`, which the reader treats as "start from the beginning". Step 3's handler rejects a
*present but malformed* cursor with a 400 before calling the reader, so a caller never silently
restarts. The unit boundary is the codec; the policy is the route's.

- [ ] **Step 2: Run it to verify it fails**

```sh
pnpm test:unit tests/unit/api-cursor.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/api/activity`.

- [ ] **Step 3: Write the implementation**

`src/lib/server/api/activity.ts`:

```ts
import { sql } from 'drizzle-orm';
import { currentHorizon } from '../audit';
import type { Db } from '../db';

/** Above this a page stops being a page. Matches `queryEvents`' MAX_LIMIT: one
 * table should not have two caps. */
const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 100;

export interface ActivityRow {
	// Serialised as a string, not a number: `seq` is bigserial and outruns a JS
	// number, and a consumer parsing JSON gets a lossy value with no warning.
	seq: string;
	at: string;
	action: string;
	actorType: string;
	subjectType: string | null;
	subjectId: string | null;
	requestId: string | null;
	meta: unknown;
}

export interface ActivityPage {
	events: ActivityRow[];
	/** Null when the page is empty — there is no new position to report. */
	cursor: string | null;
}

export function encodeCursor(position: { xmin: bigint; seq: bigint }): string {
	return Buffer.from(`${position.xmin}:${position.seq}`).toString('base64url');
}

/**
 * Opaque both ways (spec §7.1.1): a caller must not be able to construct one,
 * because it encodes two values today and the key must stay changeable without
 * a `/v2`. Anything that is not one of ours is null, and the route turns a
 * *present* malformed cursor into a 400 rather than silently restarting.
 */
export function decodeCursor(raw: string | null): { xmin: bigint; seq: bigint } | null {
	if (!raw) return null;

	const decoded = Buffer.from(raw, 'base64url').toString('utf8');
	const match = /^(\d+):(\d+)$/.exec(decoded);
	if (!match) return null;

	return { xmin: BigInt(match[1]), seq: BigInt(match[2]) };
}

/**
 * The window subsystems A and B already read (B §1.1), for the reason they read
 * it: `seq` is `bigserial`, assigned at INSERT and not at COMMIT, so a row with
 * a lower `seq` can become visible *after* a higher one has been handed out. A
 * consumer paging on `seq` alone skips it permanently and is never told.
 *
 * `currentHorizon` is the oldest transaction still running; everything below it
 * has completed, so ordering by `(xmin, seq)` under it is stable forever.
 *
 * **`ip`, `ua` and `actor_id` are absent from the projection, not from a later
 * serializer** (spec §7.2). The personal columns never leave Postgres, so a
 * column added to `audit_event` tomorrow is withheld by construction rather
 * than published until somebody notices.
 */
export async function readActivity(
	db: Db,
	input: { cursor: { xmin: bigint; seq: bigint } | null; action?: string; limit?: number }
): Promise<ActivityPage> {
	const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
	const horizon = await currentHorizon(db);
	const cursor = input.cursor ?? { xmin: 0n, seq: 0n };
	const actionPrefix = input.action ? `${input.action}%` : null;

	const rows = (await db.execute(sql`
		SELECT seq::text AS seq,
		       xmin::text::bigint AS xmin,
		       at,
		       action,
		       actor_type AS "actorType",
		       subject_type AS "subjectType",
		       subject_id AS "subjectId",
		       request_id AS "requestId",
		       meta
		FROM audit_event
		WHERE xmin::text::bigint < ${horizon}
		  AND (xmin::text::bigint, seq) > (${cursor.xmin}, ${cursor.seq})
		  AND (${actionPrefix}::text IS NULL OR action LIKE ${actionPrefix})
		ORDER BY xmin::text::bigint, seq
		LIMIT ${limit}
	`)) as unknown as (ActivityRow & { xmin: string; at: Date })[];

	const last = rows.at(-1);

	return {
		events: rows.map((row) => ({
			seq: row.seq,
			at: row.at.toISOString(),
			action: row.action,
			actorType: row.actorType,
			subjectType: row.subjectType,
			subjectId: row.subjectId,
			requestId: row.requestId,
			meta: row.meta
		})),
		cursor: last ? encodeCursor({ xmin: BigInt(last.xmin), seq: BigInt(last.seq) }) : null
	};
}
```

- [ ] **Step 4: Run the cursor test to verify it passes**

```sh
pnpm test:unit tests/unit/api-cursor.test.ts
```

Expected: PASS, 4 tests.

- [ ] **Step 5: Write the failing integration test**

This is the test the whole task exists for. `tests/integration/api-activity.test.ts`:

```ts
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import { decodeCursor, readActivity } from '../../src/lib/server/api/activity';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

describe('activity window', () => {
	it('never returns a personal column', async () => {
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'requester', id: 'req-personal' },
			subjectType: 'document',
			subjectId: 'doc-1',
			ip: '198.51.100.7',
			ua: 'Mozilla/5.0 (a real browser string)'
		});

		const page = await readActivity(db, { cursor: null, action: 'document.downloaded' });
		const serialised = JSON.stringify(page);

		expect(serialised).not.toContain('198.51.100.7');
		expect(serialised).not.toContain('Mozilla');
		expect(serialised).not.toContain('req-personal');
		// The actor's *type* is exposed; its id is not (spec §7.2).
		expect(page.events.some((event) => event.actorType === 'requester')).toBe(true);
	});

	it('delivers a row whose transaction committed after a later seq was read', async () => {
		// The whole reason the cursor is (xmin, seq) and not seq (spec §7.1.1).
		// A slow transaction takes a low seq and commits last; a seq-only cursor
		// advances past it and never comes back.
		const marker = `concurrency-${crypto.randomUUID()}`;
		const slow = createDb(process.env.TEST_DATABASE_URL!);

		try {
			await slow.db.execute(sql`BEGIN`);
			// Takes the lower seq, holds it uncommitted.
			await slow.db.execute(sql`
				INSERT INTO audit_event (actor_type, action) VALUES ('system', ${`${marker}.slow`})
			`);

			// Commits with a higher seq while the first is still open.
			await recordEvent(db, { action: `${marker}.fast`, actor: { type: 'system', id: null } });

			const first = await readActivity(db, { cursor: null, action: marker });
			// The uncommitted row is invisible, and the committed one sorts above
			// the horizon, so neither is delivered yet.
			expect(first.events).toHaveLength(0);

			await slow.db.execute(sql`COMMIT`);

			const second = await readActivity(db, { cursor: null, action: marker });
			expect(second.events.map((event) => event.action).sort()).toEqual([
				`${marker}.fast`,
				`${marker}.slow`
			]);
		} finally {
			await slow.close();
		}
	});

	it('pages without repeating or skipping', async () => {
		const marker = `paging-${crypto.randomUUID()}`;
		for (let index = 0; index < 25; index++) {
			await recordEvent(db, {
				action: `${marker}.event`,
				actor: { type: 'system', id: null },
				subjectId: String(index)
			});
		}

		const seen: string[] = [];
		let cursor: string | null = null;

		for (let page = 0; page < 10; page++) {
			const result = await readActivity(db, {
				cursor: decodeCursor(cursor),
				action: marker,
				limit: 10
			});
			if (result.events.length === 0) break;
			seen.push(...result.events.map((event) => event.subjectId!));
			cursor = result.cursor;
		}

		expect(seen).toEqual(Array.from({ length: 25 }, (_, index) => String(index)));
	});

	it('clamps a limit above the cap rather than refusing it', async () => {
		const page = await readActivity(db, { cursor: null, limit: 100_000 });
		expect(page.events.length).toBeLessThanOrEqual(500);
	});
});
```

- [ ] **Step 6: Run it to verify the concurrency case fails against a `seq`-only cursor**

Before running the suite as written, prove the test discriminates. Temporarily change the two
predicate lines in `readActivity` to a `seq`-only window:

```sql
		WHERE seq > ${cursor.seq}
		ORDER BY seq
```

Then run:

```sh
pnpm test:integration tests/integration/api-activity.test.ts -t 'committed after a later seq'
```

Expected: **FAIL** — the slow row is skipped. **Revert the edit** and re-run; it must pass. A test
that passes both ways is not testing the thing this task exists for, and this is the one place in
D1 where that mistake is invisible.

- [ ] **Step 7: Run the full file**

```sh
pnpm test:integration tests/integration/api-activity.test.ts
```

Expected: PASS, 4 tests.

- [ ] **Step 8: Commit**

```sh
pnpm format
git add src/lib/server/api/activity.ts tests/unit/api-cursor.test.ts tests/integration/api-activity.test.ts
git commit -m "feat(api): the activity window, keyed on (xmin, seq) under the horizon"
```

---

## Task 6: The endpoint and the read ledger

**Files:**

- Create: `src/lib/server/api/reads.ts`
- Create: `src/routes/api/v1/activity/+server.ts`
- Test: `tests/integration/api-reads.test.ts`
- Test: `tests/e2e/api.spec.ts`

**Interfaces:**

- Consumes: `requireToken`, `API_HEADERS` (Task 4); `readActivity`, `decodeCursor` (Task 5);
  `apiTokenRead` (Task 1).
- Produces: `recordRead(db, input: { tokenId: string; events: ActivityRow[] }): Promise<void>`

- [ ] **Step 1: Write the failing ledger test**

`tests/integration/api-reads.test.ts`:

```ts
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiTokenRead } from '../../src/lib/server/db/schema';
import { createToken } from '../../src/lib/server/api/tokens';
import { recordRead } from '../../src/lib/server/api/reads';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

async function tokenId(): Promise<string> {
	const rows = (await db.execute(sql`
		INSERT INTO staff_user (oidc_sub, email, name, role)
		VALUES (
			${`sub-${crypto.randomUUID()}`},
			${`${crypto.randomUUID()}@example.test`},
			'Test Staff',
			'admin'
		)
		RETURNING id
	`)) as unknown as { id: string }[];

	const { id } = await createToken(db, {
		name: 'reader',
		capabilities: ['activity:read'],
		expiresAt: null,
		staffId: rows[0].id
	});
	return id;
}

function rowsFor(id: string) {
	return db
		.select()
		.from(apiTokenRead)
		.where(and(eq(apiTokenRead.tokenId, id), eq(apiTokenRead.day, sql`current_date`)));
}

describe('read ledger', () => {
	it('collapses a day of reads into one row and widens the seq span', async () => {
		const id = await tokenId();

		await recordRead(db, {
			tokenId: id,
			events: [{ seq: '50' }, { seq: '60' }] as never
		});
		await recordRead(db, {
			tokenId: id,
			events: [{ seq: '20' }, { seq: '90' }] as never
		});

		const [row] = await rowsFor(id);
		expect(row.count).toBe(2);
		expect(row.firstSeq).toBe(20n);
		expect(row.lastSeq).toBe(90n);
	});

	it('counts an empty page without destroying the span', async () => {
		const id = await tokenId();

		await recordRead(db, { tokenId: id, events: [{ seq: '7' }] as never });
		await recordRead(db, { tokenId: id, events: [] });

		const [row] = await rowsFor(id);
		expect(row.count).toBe(2);
		// A poll that returned nothing must not null out what the token has seen.
		expect(row.firstSeq).toBe(7n);
		expect(row.lastSeq).toBe(7n);
	});
});
```

- [ ] **Step 2: Run it to verify it fails**

```sh
pnpm test:integration tests/integration/api-reads.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/api/reads`.

- [ ] **Step 3: Write the ledger**

`src/lib/server/api/reads.ts`:

```ts
import { sql } from 'drizzle-orm';
import type { ActivityRow } from './activity';
import type { Db } from '../db';

/**
 * One row per token per day (spec §8.2). Not the audit log: `audit_event`
 * forbids DELETE and `retention.ts` does not sweep it, so a consumer polling
 * every minute would write permanent rows forever. This table is ordinary,
 * because it is operational evidence about an integration rather than a record
 * of a decision about a person.
 *
 * One upsert, in the shape `ratelimit.ts` uses, on a path that already performs
 * one for the limiter. `LEAST`/`GREATEST` ignore NULL, so a poll that returned
 * nothing increments the count and leaves the span alone.
 */
export async function recordRead(
	db: Db,
	input: { tokenId: string; events: readonly ActivityRow[] }
): Promise<void> {
	const seqs = input.events.map((event) => BigInt(event.seq));
	const first = seqs.length > 0 ? seqs.reduce((a, b) => (a < b ? a : b)) : null;
	const last = seqs.length > 0 ? seqs.reduce((a, b) => (a > b ? a : b)) : null;

	await db.execute(sql`
		INSERT INTO api_token_read (token_id, day, count, first_seq, last_seq)
		VALUES (${input.tokenId}, current_date, 1, ${first}, ${last})
		ON CONFLICT (token_id, day) DO UPDATE SET
			count = api_token_read.count + 1,
			first_seq = LEAST(api_token_read.first_seq, EXCLUDED.first_seq),
			last_seq = GREATEST(api_token_read.last_seq, EXCLUDED.last_seq)
	`);
}
```

- [ ] **Step 4: Run it to verify it passes**

```sh
pnpm test:integration tests/integration/api-reads.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 5: Write the route**

`src/routes/api/v1/activity/+server.ts`:

```ts
import { error, json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { decodeCursor, readActivity } from '$lib/server/api/activity';
import { API_HEADERS, requireToken } from '$lib/server/api/guard';
import { recordRead } from '$lib/server/api/reads';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const token = await requireToken(event, 'activity:read');

	const raw = event.url.searchParams.get('cursor');
	const cursor = decodeCursor(raw);
	// A cursor that was sent but is not ours is a 400, never a silent restart
	// from the beginning: a consumer that quietly re-read the whole log would
	// look like it was working (spec §7.1.1).
	if (raw && !cursor) throw error(400, 'invalid cursor');

	const limitParam = event.url.searchParams.get('limit');
	const limit = limitParam ? Number(limitParam) : undefined;
	if (limit !== undefined && !Number.isInteger(limit)) throw error(400, 'invalid limit');

	const page = await readActivity(getDb(), {
		cursor,
		action: event.url.searchParams.get('action') ?? undefined,
		limit
	});

	await recordRead(getDb(), { tokenId: token.id, events: page.events });

	return json(page, { headers: API_HEADERS });
};
```

- [ ] **Step 6: Write the e2e test**

`tests/e2e/api.spec.ts`. Check `tests/e2e/` for how an existing spec seeds a staff session and reuse
that helper rather than writing a new one:

```ts
import { expect, test } from '@playwright/test';

test('refuses a request with no credential', async ({ request }) => {
	const response = await request.get('/api/v1/activity');
	expect(response.status()).toBe(401);
});

test('refuses a credential that is not a token', async ({ request }) => {
	const response = await request.get('/api/v1/activity', {
		headers: { authorization: 'Bearer tc_AAAAAAAA_' + 'A'.repeat(52) }
	});
	expect(response.status()).toBe(401);
});

test('serves activity to a token, sets no cookie and is never cached', async ({ request }) => {
	// Mint through the admin surface, which is the only way a token exists.
	const token = await mintTokenViaAdmin(request, ['activity:read']);

	const response = await request.get('/api/v1/activity?limit=5', {
		headers: { authorization: `Bearer ${token}` }
	});

	expect(response.status()).toBe(200);
	expect(response.headers()['cache-control']).toBe('no-store');
	// The permanent invariant: no route outside /access sets a cookie.
	expect(response.headers()['set-cookie']).toBeUndefined();

	const body = await response.json();
	expect(Array.isArray(body.events)).toBe(true);
	for (const event of body.events) {
		expect(event).not.toHaveProperty('ip');
		expect(event).not.toHaveProperty('ua');
		expect(event).not.toHaveProperty('actorId');
	}
});

test('refuses a cursor the caller made up', async ({ request }) => {
	const token = await mintTokenViaAdmin(request, ['activity:read']);
	const response = await request.get('/api/v1/activity?cursor=42', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(400);
});

test('refuses a token without the capability', async ({ request }) => {
	const token = await mintTokenViaAdmin(request, ['facts:write']);
	const response = await request.get('/api/v1/activity', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(response.status()).toBe(403);
});
```

`mintTokenViaAdmin` does not exist yet — it is written in Task 7, where the admin surface it drives
is built. Until then these tests will not run; that is expected and Task 7 finishes them.

- [ ] **Step 7: Commit**

```sh
pnpm format
git add src/lib/server/api/reads.ts src/routes/api/v1 tests/integration/api-reads.test.ts tests/e2e/api.spec.ts
git commit -m "feat(api): GET /api/v1/activity and the per-day read ledger"
```

---

## Task 7: The admin surface

**Files:**

- Create: `src/routes/(admin)/admin/tokens/+page.server.ts`
- Create: `src/routes/(admin)/admin/tokens/+page.svelte`
- Create: `src/routes/(admin)/admin/tokens/new/+page.server.ts`
- Create: `src/routes/(admin)/admin/tokens/new/+page.svelte`
- Modify: `tests/e2e/api.spec.ts` (add `mintTokenViaAdmin`)

**Interfaces:**

- Consumes: `createToken`, `listTokens`, `revokeToken` (Task 3); `API_CAPABILITIES` (Task 1).
- Produces: `mintTokenViaAdmin(request, capabilities): Promise<string>` for the e2e suite.

Follow `src/routes/(admin)/admin/rules/` exactly for structure, form actions, validation shape and
markup conventions — it is the closest existing surface (list, create, edit) and this one is
strictly simpler. Read all six of its files before writing any of these four.

- [ ] **Step 1: Write the list page's load and revoke action**

`src/routes/(admin)/admin/tokens/+page.server.ts`:

```ts
import { fail } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { listTokens, revokeToken } from '$lib/server/api/tokens';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ tokens: await listTokens(getDb()) });

export const actions: Actions = {
	revoke: async ({ request, locals }) => {
		const form = await request.formData();
		const id = form.get('id');
		if (typeof id !== 'string' || !id) return fail(400, { message: 'missing id' });

		await revokeToken(getDb(), { id, staffId: locals.staff!.id });

		return { revoked: true };
	}
};
```

Check `locals.staff`'s exact shape in `src/routes/(admin)/admin/+layout.server.ts` and use the same
property for the staff user id that the rules surface uses when it records an event.

- [ ] **Step 2: Write the mint page**

`src/routes/(admin)/admin/tokens/new/+page.server.ts`:

```ts
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { API_CAPABILITIES } from '$lib/api-types';
import { getDb } from '$lib/server/db';
import { createToken } from '$lib/server/api/tokens';
import type { Actions } from './$types';

const mintSchema = z.object({
	name: z.string().trim().min(1).max(100),
	capabilities: z.array(z.enum(API_CAPABILITIES)).min(1),
	expiresAt: z
		.string()
		.trim()
		.transform((value) => (value ? new Date(value) : null))
		.refine((value) => value === null || !Number.isNaN(value.getTime()), 'invalid date')
});

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const form = await request.formData();
		const parsed = mintSchema.safeParse({
			name: form.get('name'),
			capabilities: form.getAll('capabilities'),
			expiresAt: form.get('expiresAt') ?? ''
		});

		if (!parsed.success) return fail(400, { message: 'invalid input' });

		const { token } = await createToken(getDb(), {
			...parsed.data,
			staffId: locals.staff!.id
		});

		// Returned to the page, never persisted and never logged: this is the one
		// moment the credential exists outside the caller's hands (spec §3.2).
		return { token };
	}
};
```

- [ ] **Step 3: Write the two Svelte pages**

`new/+page.svelte` renders a name field, one checkbox per `API_CAPABILITIES` entry, an optional
expiry, and — when the action returns `token` — the credential once, with wording that says it
cannot be shown again. `+page.svelte` renders the table from `listTokens` with a revoke button per
live row. Match the markup, class names and message-import conventions in
`src/routes/(admin)/admin/rules/+page.svelte`; add any new UI strings to `messages/{locale}.json`
for every enabled locale, never as literals in the component.

- [ ] **Step 4: Write the e2e helper**

Add to `tests/e2e/api.spec.ts`, above the tests:

```ts
import type { APIRequestContext } from '@playwright/test';

/**
 * The only way a token comes into existence. Deliberately drives the real admin
 * form rather than inserting a row: a token minted by a fixture would not prove
 * the surface that mints it works.
 */
async function mintTokenViaAdmin(
	request: APIRequestContext,
	capabilities: string[]
): Promise<string> {
	const response = await request.post('/admin/tokens/new', {
		form: {
			name: `e2e-${Date.now()}`,
			expiresAt: '',
			...Object.fromEntries(capabilities.map((c, i) => [`capabilities[${i}]`, c]))
		}
	});

	expect(response.ok()).toBe(true);

	const match = /tc_[A-Z2-7]{8}_[A-Z2-7]{52}/.exec(await response.text());
	if (!match) throw new Error('admin mint page did not return a token');

	return match[0];
}
```

The form-field encoding for a repeated checkbox must match what `form.getAll('capabilities')`
expects — check against the rules surface's multi-value tier checkboxes and adjust. The staff
session comes from the e2e project's existing storage state; if `api.spec.ts` needs to run under the
authenticated project, register it there the way the other admin specs are.

- [ ] **Step 5: Run the e2e suite**

```sh
pnpm test:e2e tests/e2e/api.spec.ts
```

Expected: PASS, 5 tests. This is the first run of Task 6's tests too.

- [ ] **Step 6: Commit**

```sh
pnpm format
git add src/routes/\(admin\)/admin/tokens messages tests/e2e/api.spec.ts
git commit -m "feat(admin): mint, list and revoke API tokens"
```

---

## Task 8: Operator documentation, the honesty note, and the full gate

**Files:**

- Modify: `docs/self-hosting.md`
- Create: `docs/superpowers/subsystem-d1-carryover.md`

- [ ] **Step 1: Write the operator section**

Add a section to `docs/self-hosting.md`, in the position its table of contents implies, covering:

- What a token is, how to mint one, and that the credential is shown once.
- The two capabilities, and that `facts:write` does nothing until D2.
- `GET /api/v1/activity`: the bearer header, the opaque cursor, `action` and `limit`, and the
  **additive-only contract** — new action names may appear at any time and a consumer must ignore
  unknown ones (spec §7.3).
- That `ip`, `ua` and `actor_id` are never returned, and what that means for per-person attribution.
- **The honesty note, in the shape §13 of the audit-sink section uses.** State plainly what read
  evidence does and does not give: `api_token_read` records one row per token per day with a count
  and the `seq` span, so "which rows did this token see" is answerable and "at what time, from what
  address, in which request" is not. A deployment needing that reads its reverse proxy's logs.

Match the file's 80-column wrapping. Verify it:

```sh
python3 - <<'PY'
import pathlib
lines = pathlib.Path('docs/self-hosting.md').read_text().split('\n')
infence = False
for i, line in enumerate(lines, 1):
    if line.startswith('```'):
        infence = not infence
        continue
    if not infence and len(line) > 80 and not line.startswith('|'):
        print(i, len(line))
PY
```

Expected: only the four pre-existing long lines — **280, 282, 341 and 477 as of this plan's
writing**, shifted down by however many lines the new section adds above them — and none of the new
ones. Their lengths are 81, 81, 96 and 81; match on the lengths rather than the numbers if the
section lands above them.

- [ ] **Step 2: Run the full gate**

```sh
pnpm lint && pnpm check && pnpm build && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Then the no-secrets property CI depends on:

```sh
env -i PATH="$PATH" HOME="$HOME" pnpm check
env -i PATH="$PATH" HOME="$HOME" pnpm build
```

Expected: all green, both `env -i` runs exit 0. Record the suite counts — they go in the carry-over.

- [ ] **Step 3: Write the carry-over**

`docs/superpowers/subsystem-d1-carryover.md`, in the shape `subsystem-b2-carryover.md` uses: what
the plan deviated from and why, what was measured, and what defects stand. Evaluate honestly rather
than copying — but these are the candidates a reader will want addressed:

- **The `api-token` actor variant has no writer in D1.** Justified in Task 3; say whether it still
  looks right after building the read API, or whether it should have waited for D2.
- **`resolveToken` hashes unconditionally**, but an unknown lookup still costs one fewer index hit
  than a real one. Whether that residual timing difference is worth anything to an attacker.
- **The rate limit is 120/minute per token**, chosen without measurement. Say so.
- **`api_token_read` is never swept.** It is bounded at one row per token per day, so it grows
  slowly and forever. Nothing deletes it, and `retention.ts` was not extended. Decide whether that
  is a defect or a deliberate omission, and record which.
- Whether the Task 5 Step 6 counterfactual actually discriminated, and what its failure output said.

- [ ] **Step 4: Commit**

```sh
pnpm format
git add docs
git commit -m "docs(api): the inbound API, and what its read evidence cannot promise"
```

---

## Self-Review

**Spec coverage.** §2 → Task 4 (`API_HEADERS`, `requireToken` outside hooks) and Task 6's route,
with the no-cookie and `no-store` properties asserted in Task 6 Step 6. §2.1 → Task 4's placement,
argued in the docstring. §3.1 → Task 2's `TOKEN` regex and `mintToken`. §3.2 → Task 1's
`token_hash`, Task 3's `createToken` returning the credential once, and the "stores no copy" test.
§3.3 → Task 1's tables, including `revoked_at` as a soft delete. §3.4 → Task 1's `API_CAPABILITIES`
and both CHECK constraints. §3.5 → Task 3's `touchToken` and its coarsening test. §3.6 → Task 4's
`consumeRateLimit`. §7.1 → Task 6's route with the 500 cap in Task 5. §7.1.1 → Task 5 entire,
including the counterfactual at Step 6. §7.2 → Task 5's SQL projection, strengthened from the spec's
serializer to a projection, plus Task 5's "never returns a personal column" test. §7.3 → Task 8's
operator section. §8.1 → Task 3 Step 1, and `api_token.created`/`api_token.revoked` in Task 3.
§8.2 → Tasks 1 and 6's `api_token_read`. §9's token bullet → Task 7.

**Deliberately not built (D2's plan owns them):** §4 labels, §5 facts, §5.6's
`domainIsRuleMatched` predicate, §6's rule change, §9's label and facts surfaces, and the
`api.fact.*` action names. §8.1's `api.fact.deleted` is reserved in the spec, not written here.

**One strengthening over the spec, called out rather than silent.** §7.2 describes a serializer
allowlist; Task 5 omits the personal columns from the SQL projection instead, so they never leave
Postgres. Strictly stronger, same intent. Worth a line in the carry-over.

**Type consistency.** `ResolvedToken` is produced by Task 3 and consumed by Task 4. `ActivityRow`
and `ActivityPage` are produced by Task 5 and consumed by Tasks 6's route and ledger. `ApiCapability`
flows from Task 1 into Tasks 3, 4 and 7. `encodeCursor`/`decodeCursor` are named identically in
Tasks 5, 6 and their tests. `seq` is a string in `ActivityRow` and a `bigint` in the cursor and the
ledger — deliberate, and the ledger converts explicitly with `BigInt(event.seq)`.

**One ordering hazard.** Task 6 writes e2e tests that call `mintTokenViaAdmin`, which Task 7 defines.
Task 6's commit therefore leaves `tests/e2e/api.spec.ts` failing to resolve a helper. This is stated
in Task 6 Step 6 and closed in Task 7 Step 5. An executor running the full gate between those two
tasks will see e2e fail; that is expected, and the alternative — a fixture that inserts a token row
directly — would not prove the mint surface works.
