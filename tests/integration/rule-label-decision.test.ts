import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRule,
	apiToken,
	apiTokenLabel,
	auditEvent,
	document as documentTable,
	documentCategory,
	domainLabel,
	label
} from '../../src/lib/server/db/schema';
import { domainScopeWidens } from '../../src/lib/server/nda/acceptance';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { assertFacts } from '../../src/lib/server/api/facts';
import { createToken } from '../../src/lib/server/api/tokens';
import { createLabel } from '../../src/lib/server/access/labels';
import { seedRule, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let docId: string;

beforeAll(async () => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `cat-${randomUUID()}` })
		.returning();
	const [doc] = await db
		.insert(documentTable)
		.values({
			slug: `req-${randomUUID()}`,
			categoryId: category!.id,
			tier: 'request',
			status: 'published'
		})
		.returning();
	docId = doc!.id;
});

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	// Rules are shared state every case in this file and access-verify.test.ts
	// mutates. Children before parents: `domain_label` and `api_token_label`
	// reference `api_token` and `label`, both left behind by this file's own
	// cases with no cleanup until now — the same order-dependent failure
	// facts.test.ts's `afterAll` was written to avoid.
	await db.delete(domainLabel);
	await db.delete(apiTokenLabel);
	await db.delete(apiToken);
	await db.delete(accessRule);
	await db.delete(label);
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
	// debugging "the customer rule didn't fire" sees an ordinary `review` and
	// no answer.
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
		// `arrayContaining`, not an exact array: `labelledDomain`'s own rule
		// requires the same label and is unsatisfied too, so it is filtered
		// alongside `denyId` — both are correctly reported, and this test's
		// concern is only that the refusal is among them.
		expect(await decisionMeta(requestId)).toMatchObject({
			labelFiltered: expect.arrayContaining([denyId])
		});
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
