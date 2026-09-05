import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRule, apiToken, domainLabel, label } from '../../src/lib/server/db/schema';
import { domainScopeWidens } from '../../src/lib/server/nda/acceptance';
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
		expect(await domainScopeWidens(db, domain)).toBe(false);
	});

	it('still widens for an unconditional auto_approve, which is every pre-D2 rule', async () => {
		const domain = `${randomUUID().slice(0, 8)}.example`;
		await db.insert(accessRule).values({ pattern: domain, action: 'auto_approve' });

		expect(await domainScopeWidens(db, domain)).toBe(true);
	});
});
