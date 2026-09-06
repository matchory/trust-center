import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRule, apiToken, domainLabel, label } from '../../src/lib/server/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { rejectionCause } from '../helpers/db';
import { seedStaff } from '../setup/fixtures';
import {
	createLabel,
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

// Every access_rule this file inserts, so it can be swept up in afterAll: the
// integration suite shares one Postgres with fileParallelism disabled, and an
// unconditional auto_approve rule left behind is visible to every file that
// runs after this one — including the verification and delivery suites, which
// read the whole table through matchRule().
const createdRuleIds: string[] = [];

afterAll(async () => {
	// Children before parents: access_rule references label.
	if (createdRuleIds.length > 0) {
		await db.delete(accessRule).where(inArray(accessRule.id, createdRuleIds));
	}
	await close();
});

async function seedLabel(key = `k-${randomUUID().slice(0, 8)}`): Promise<string> {
	const [row] = await db.insert(label).values({ key }).returning({ id: label.id });
	return row!.id;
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
	// name, not a prefix: a test in D1 passed on a substring of a longer
	// auto-generated name and proved nothing.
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
			assertedBy: await seedApiToken()
		});

		await db.delete(label).where(eq(label.id, labelId));

		const rows = await db.select().from(domainLabel).where(eq(domainLabel.labelId, labelId));
		expect(rows).toHaveLength(0);
	});
});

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
		const id = await createLabel(db, {
			key: `used-${randomUUID().slice(0, 8)}`,
			description: null
		});
		await seedRule(id);

		await expect(deleteLabel(db, id)).rejects.toBeInstanceOf(LabelInUse);
	});

	it('deletes a label nothing references', async () => {
		const id = await createLabel(db, {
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
