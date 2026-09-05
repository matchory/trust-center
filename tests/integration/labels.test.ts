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
