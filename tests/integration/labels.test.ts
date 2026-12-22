import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRule, domainLabel, label, staffUser } from '../../src/lib/server/db/schema';
import { eq, inArray, sql } from 'drizzle-orm';
import { patternMatches } from '../../src/lib/server/access/rules';
import { rejectionCause } from '../helpers/db';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';
import {
	createLabel,
	createLabelFromName,
	deleteLabel,
	labelIdsForDomain,
	labelsByKey,
	LabelInUse
} from '../../src/lib/server/access/labels';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

// Everything this file inserts, so afterAll can remove exactly that: the
// integration suite shares one Postgres with fileParallelism disabled, and an
// unconditional auto_approve rule left behind is visible to every file that
// runs after this one — including the verification and delivery suites, which
// read the whole table through matchRule(). The labels, facts, tokens and
// staff rows leaked just as freely; they were merely quieter about it until
// some other file's table-wide delete tripped over one.
const createdRuleIds: string[] = [];
const createdLabelIds: string[] = [];
const createdClientIds: string[] = [];
const createdStaffIds: string[] = [];

afterAll(async () => {
	// Children before parents, every clause bounded by an id above. The
	// referencing set, enumerated rather than discovered one failure at a time:
	// `access_rule.required_label_id` is RESTRICT (23001), so the rules go
	// first; `domain_label.label_id` would cascade with its label, but
	// `domain_label.asserted_by` has *no* cascade onto
	// `service_principal` (23503), so the facts go before the clients; and
	// `created_by_staff_id` has none onto `staff_user`, so the clients go before
	// the staff rows.
	await db.delete(accessRule).where(inArray(accessRule.id, createdRuleIds));
	await db.delete(domainLabel).where(inArray(domainLabel.labelId, createdLabelIds));
	await deleteApiClients(db, createdClientIds);
	await db.delete(label).where(inArray(label.id, createdLabelIds));
	await db.delete(staffUser).where(inArray(staffUser.id, createdStaffIds));
	await close();
});

async function seedLabel(key = `k-${randomUUID().slice(0, 8)}`): Promise<string> {
	const [row] = await db.insert(label).values({ key, name: key }).returning({ id: label.id });
	createdLabelIds.push(row!.id);
	return row!.id;
}

/** `createLabel`, remembering the id so `afterAll` deletes exactly it. */
async function newLabel(input: { key: string; description: string | null }): Promise<string> {
	const id = await createLabel(db, input);
	createdLabelIds.push(id);
	return id;
}

async function seedRule(requiredLabelId: string): Promise<string> {
	// A random pattern per call, not the fixed `acme.example` this test used to
	// share: a leaked unconditional auto_approve for a guessable domain is
	// exactly what makes an unrelated file's decision depend on run order.
	const pattern = `r-${randomUUID().slice(0, 8)}.example`;
	const [row] = await db
		.insert(accessRule)
		.values({ pattern, action: 'auto_approve', requiredLabelId })
		.returning({ id: accessRule.id });
	createdRuleIds.push(row!.id);
	return row!.id;
}

async function seedClient(): Promise<string> {
	const createdBy = await seedStaff(db);
	createdStaffIds.push(createdBy);

	const { principalId } = await createApiClient(db, {
		scopes: ['facts:write'],
		staffId: createdBy
	});
	createdClientIds.push(principalId);
	return principalId;
}

// Two people create a label of the same name at once. The other's insert is
// held uncommitted, so this one reads the key as free, waits on the unique
// index, and learns it is taken only when the other commits.
it('takes the next free key when another create wins the one made from the name', async () => {
	const key = `race-${randomUUID().slice(0, 8)}`;
	let commit!: () => void;
	const released = new Promise<void>((resolve) => (commit = resolve));
	let inserted!: () => void;
	const isInserted = new Promise<void>((resolve) => (inserted = resolve));
	const other = db.transaction(async (tx) => {
		createdLabelIds.push(await createLabel(tx, { key, name: 'Theirs', description: null }));
		inserted();
		await released;
	});
	await isInserted;

	const mine = createLabelFromName(db, { key, name: 'Mine', description: null });
	try {
		await expect
			.poll(async () => {
				const [row] = await db.execute<{ n: string }>(sql`
						SELECT count(*)::text AS n FROM pg_stat_activity
						WHERE wait_event_type = 'Lock' AND datname = current_database()`);
				return Number(row!.n);
			})
			.toBeGreaterThan(0);
	} finally {
		commit();
		await other;
	}

	const created = await mine;
	createdLabelIds.push(created.id);
	expect(created.key).toBe(`${key}-2`);
});

// The same race inside a caller's transaction, which is how the console's
// create runs it: the refused insert must end only its own savepoint, or the
// caller's transaction would be aborted and nothing after it could commit.
it('retries inside a caller’s transaction, which stays usable and commits', async () => {
	const key = `race-${randomUUID().slice(0, 8)}`;
	let commit!: () => void;
	const released = new Promise<void>((resolve) => (commit = resolve));
	let inserted!: () => void;
	const isInserted = new Promise<void>((resolve) => (inserted = resolve));
	const other = db.transaction(async (tx) => {
		createdLabelIds.push(await createLabel(tx, { key, name: 'Theirs', description: null }));
		inserted();
		await released;
	});
	await isInserted;

	const alsoKey = `also-${randomUUID().slice(0, 8)}`;
	const outer = db.transaction(async (tx) => {
		const created = await createLabelFromName(tx, { key, name: 'Mine', description: null });
		createdLabelIds.push(created.id);
		// Fails with "current transaction is aborted" if the retry's failure
		// had not been confined to its savepoint.
		createdLabelIds.push(await createLabel(tx, { key: alsoKey, name: 'Also', description: null }));
		return created;
	});
	try {
		await expect
			.poll(async () => {
				const [row] = await db.execute<{ n: string }>(sql`
						SELECT count(*)::text AS n FROM pg_stat_activity
						WHERE wait_event_type = 'Lock' AND datname = current_database()`);
				return Number(row!.n);
			})
			.toBeGreaterThan(0);
	} finally {
		commit();
		await other;
	}

	const created = await outer;
	expect(created.key).toBe(`${key}-2`);
	const stored = await db
		.select({ key: label.key })
		.from(label)
		.where(inArray(label.key, [`${key}-2`, alsoKey]));
	expect(stored.map((row) => row.key).sort()).toEqual([alsoKey, `${key}-2`].sort());
});

describe('label schema', () => {
	// `rejectionCause` returns the database's own message, not an error object:
	// Drizzle wraps the driver error and `message` is only `Failed query: …`,
	// so the cause is where the constraint name lives. Asserted on the full
	// name, not a prefix: a test in D1 passed on a substring of a longer
	// auto-generated name and proved nothing.
	it('refuses two labels sharing a key', async () => {
		const key = `dup-${randomUUID().slice(0, 8)}`;
		await seedLabel(key);

		const cause = await rejectionCause(db.insert(label).values({ key, name: key }));
		expect(cause).toContain('violates unique constraint');
		expect(cause).toContain('label_key_unique');
	});

	it('refuses one pattern carrying the same label twice', async () => {
		const labelId = await seedLabel();
		const assertedBy = await seedClient();
		const row = { pattern: '*.acme.example', labelId, assertedBy };

		await db.insert(domainLabel).values(row);

		const cause = await rejectionCause(db.insert(domainLabel).values(row));
		expect(cause).toContain('domain_label_pattern_label_unique');
	});

	// This constraint is what makes the admin refusal in spec §9 a database
	// guarantee rather than a check somebody remembers to write.
	it('refuses to delete a label a rule requires', async () => {
		const labelId = await seedLabel();
		await seedRule(labelId);

		// Postgres phrases this differently for RESTRICT than for the default NO
		// ACTION ("violates RESTRICT setting of foreign key constraint …"), which
		// is why this doesn't assert the NO ACTION wording — the constraint name
		// is the part that matters.
		const cause = await rejectionCause(db.delete(label).where(eq(label.id, labelId)));
		expect(cause).toContain('foreign key constraint');
		expect(cause).toContain('access_rule_required_label_id_label_id_fk');
	});

	// The inverse of the rule case, and deliberately not symmetrical: a fact is
	// re-assertable state a CRM owns, a rule is policy an operator wrote.
	it('deletes the facts carrying a label that is deleted', async () => {
		const labelId = await seedLabel();
		await db.insert(domainLabel).values({
			pattern: 'gone.example',
			labelId,
			assertedBy: await seedClient()
		});

		await db.delete(label).where(eq(label.id, labelId));

		const rows = await db.select().from(domainLabel).where(eq(domainLabel.labelId, labelId));
		expect(rows).toHaveLength(0);
	});
});

describe('label store', () => {
	it('creates a label and finds it by key', async () => {
		const key = `store-${randomUUID().slice(0, 8)}`;
		const id = await newLabel({ key, description: 'A customer' });

		expect(await labelsByKey(db, [key])).toEqual(new Map([[key, id]]));
	});

	it('reports only the keys that exist, so the caller can 422 the rest', async () => {
		const key = `known-${randomUUID().slice(0, 8)}`;
		await newLabel({ key, description: null });

		const found = await labelsByKey(db, [key, 'no-such-label']);

		expect([...found.keys()]).toEqual([key]);
	});

	it('refuses to delete a label a rule requires', async () => {
		const id = await newLabel({
			key: `used-${randomUUID().slice(0, 8)}`,
			description: null
		});
		await seedRule(id);

		await expect(deleteLabel(db, id)).rejects.toBeInstanceOf(LabelInUse);
	});

	it('deletes a label nothing references', async () => {
		const id = await newLabel({
			key: `free-${randomUUID().slice(0, 8)}`,
			description: null
		});

		expect(await deleteLabel(db, id)).toBe(true);

		expect(await db.select().from(label).where(eq(label.id, id))).toHaveLength(0);
	});

	// What the boolean is for: `/admin/labels` appends `label.deleted` only on a
	// true return. The audit log forbids DELETE, so an event written for a stale
	// id or a double-submitted form is permanent, uncorrectable noise.
	it('reports that nothing was deleted for an id that is already gone', async () => {
		expect(await deleteLabel(db, randomUUID())).toBe(false);
	});
});

describe('labelIdsForDomain', () => {
	// The wildcard rule is `patternMatches`', not SQL's: matching in the query
	// would be a second implementation of "does this domain match this pattern",
	// which spec §5.1 exists to prevent.
	it('matches a domain against exact and wildcard facts, and not against a sibling', async () => {
		const base = randomUUID().slice(0, 8);
		const exact = await newLabel({ key: `exact-${base}`, description: null });
		const wild = await newLabel({ key: `wild-${base}`, description: null });
		const other = await newLabel({ key: `other-${base}`, description: null });
		const assertedBy = await seedClient();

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
		const wild = await newLabel({ key: `bare-${base}`, description: null });

		await db.insert(domainLabel).values({
			pattern: `*.${base}.example`,
			labelId: wild,
			assertedBy: await seedClient()
		});

		expect(await labelIdsForDomain(db, `${base}.example`)).toEqual([]);
	});

	// The query narrows to candidate patterns; this pins that it narrows to
	// nothing less than the whole-table read it replaced. The reference is that
	// read, written out: every row, through `patternMatches`.
	it('returns what a whole-table read through patternMatches returns', async () => {
		const base = randomUUID().slice(0, 8);
		const assertedBy = await seedClient();
		const patterns = [
			`${base}.example`,
			`*.${base}.example`,
			`eu.${base}.example`,
			`*.eu.${base}.example`,
			`a.b.${base}.example`,
			`*.b.${base}.example`,
			`evil${base}.example`,
			`*.evil${base}.example`,
			`*.${base.slice(1)}.example`,
			`${base}.example.org`
		];
		for (const pattern of patterns) {
			const labelId = await newLabel({ key: `eq-${randomUUID().slice(0, 8)}`, description: null });
			await db.insert(domainLabel).values({ pattern, labelId, assertedBy });
		}

		const everything = await db
			.select({ pattern: domainLabel.pattern, labelId: domainLabel.labelId })
			.from(domainLabel);
		const domains = [
			`${base}.example`,
			`eu.${base}.example`,
			`x.eu.${base}.example`,
			`a.b.${base}.example`,
			`EU.${base.toUpperCase()}.Example`,
			`evil${base}.example`,
			`x.evil${base}.example`,
			`${base}.example.org`,
			`nothing-${base}.example`
		];

		for (const domain of domains) {
			const expected = new Set(
				everything.filter((row) => patternMatches(row.pattern, domain)).map((row) => row.labelId)
			);
			expect(new Set(await labelIdsForDomain(db, domain)), domain).toEqual(expected);
		}
		// Not vacuous: the fixtures do match, and more than one pattern at once.
		expect((await labelIdsForDomain(db, `a.b.${base}.example`)).length).toBe(3);
	});
});
