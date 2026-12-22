import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRule,
	auditEvent,
	document as documentTable,
	documentCategory,
	domainLabel,
	label,
	requester
} from '../../src/lib/server/db/schema';
import { domainScopeWidens } from '../../src/lib/server/nda/acceptance';
import { submitRequest } from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { assertFacts } from '../../src/lib/server/api/facts';
import { createLabel } from '../../src/lib/server/access/labels';
import { grantTiers } from '../../src/lib/server/access/scope';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { seedRule, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let docId: string;
/** Every address a case submitted for; the person, their requests and grants go with it. */
const emails: string[] = [];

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

// Labels and clients this file creates, so cleanup can delete exactly those
// rows instead of every row in the table. An unscoped delete here
// would 23503 the moment another file's leftover client still has a child row
// (nothing about a principal cascades) — see api-reads.test.ts, which
// creates such rows and relies on file-run order to never collide with this
// wholesale delete. Scoping by id makes that collision impossible instead of
// merely unlikely.
const createdLabelIds: string[] = [];
const createdClientIds: string[] = [];

/** Deletes exactly the labels/clients (and their `domain_label`/`service_principal_label`
 * rows) this file has created so far, then clears the tracking arrays. Children
 * before parents. */
async function cleanupCreated(): Promise<void> {
	if (createdLabelIds.length) {
		await db.delete(domainLabel).where(inArray(domainLabel.labelId, createdLabelIds));
	}
	if (createdClientIds.length) {
		await deleteApiClients(db, createdClientIds);
	}
	if (createdLabelIds.length) {
		await db.delete(label).where(inArray(label.id, createdLabelIds));
	}
	createdLabelIds.length = 0;
	createdClientIds.length = 0;
}

afterAll(async () => {
	// `access_rule` before `cleanupCreated()` — see the comment on `beforeEach`.
	await db.delete(accessRule);
	await cleanupCreated();
	// The grants a rule approved here are of a whole tier: left behind, each one
	// covers every document a later file publishes, and owes its agreement.
	await db.delete(requester).where(inArray(requester.email, emails));
	const [doc] = await db
		.delete(documentTable)
		.where(eq(documentTable.id, docId))
		.returning({ categoryId: documentTable.categoryId });
	await db.delete(documentCategory).where(eq(documentCategory.id, doc!.categoryId));
	await close();
});

beforeEach(async () => {
	// Rules are shared state every case in this file and access-verify.test.ts
	// mutates, and both files delete `access_rule` wholesale by agreement — see
	// access-verify.test.ts's own beforeEach. Labels and tokens are scoped
	// instead (`cleanupCreated`): unlike rules, this file is not the only
	// consumer of those tables within the same suite run.
	//
	// `access_rule` first: `required_label_id` references `label.id` with no
	// cascade (RESTRICT), and `labelledDomain()` seeds a rule that requires the
	// label it creates. Deleting the label before the rule that references it
	// raises `access_rule_required_label_id_label_id_fk`.
	await db.delete(accessRule);
	await cleanupCreated();
});

describe('the acceptance path is label-blind (spec §5.6)', () => {
	it('refuses to widen domain scope for a label-gated auto_approve, even when the label holds', async () => {
		const domain = `${randomUUID().slice(0, 8)}.example`;
		const [labelRow] = await db
			.insert(label)
			.values({ key: `customer-${randomUUID().slice(0, 8)}`, name: 'Customer' })
			.returning({ id: label.id });
		createdLabelIds.push(labelRow!.id);

		const client = await createApiClient(db, {
			scopes: ['facts:write'],
			staffId: await seedStaff(db)
		});
		createdClientIds.push(client.principalId);

		await db.insert(accessRule).values({
			pattern: domain,
			action: 'auto_approve',
			requiredLabelId: labelRow!.id
		});
		await db
			.insert(domainLabel)
			.values({ pattern: domain, labelId: labelRow!.id, assertedBy: client.principalId });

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
 * A domain, a label, a `facts:write` client scoped to it, and an auto_approve
 * rule that requires it. Everything a §6 case needs except the fact itself,
 * which is what each case varies.
 */
async function labelledDomain() {
	const suffix = randomUUID().slice(0, 8);
	const domain = `d${suffix}.example`;
	const key = `customer-${suffix}`;

	const labelId = await createLabel(db, { key, description: null });
	createdLabelIds.push(labelId);
	const { principalId, credentialId } = await createApiClient(db, {
		scopes: ['facts:write'],
		staffId: await seedStaff(db),
		labelIds: [labelId]
	});
	createdClientIds.push(principalId);
	const ruleId = await seedRule(db, {
		pattern: domain,
		priority: 10,
		tiers: ['request'],
		requiredLabelId: labelId
	});

	return { domain, key, labelId, client: { principalId, credentialId }, ruleId };
}

async function submitFrom(
	domain: string,
	tiers: readonly string[] = [],
	documentIds: readonly string[] = [docId]
) {
	const email = `person-${randomUUID()}@${domain}`;
	emails.push(email);
	return submitRequest(db, {
		email,
		name: 'A Person',
		company: 'Acme',
		justification: null,
		documentIds: [...documentIds],
		tiers,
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
		const { domain, key, client } = await labelledDomain();
		await assertFacts(db, { ...client, pattern: domain, labelKeys: [key] });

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
		const { domain, labelId, ruleId } = await labelledDomain();
		const denyId = await seedRule(db, {
			pattern: domain,
			action: 'deny',
			priority: 1,
			requiredLabelId: labelId
		});

		const { requestId, magicLinkToken } = await submitFrom(domain);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('pending');
		// Both rule ids, not just `denyId`: `labelledDomain`'s own rule requires
		// the same label and is unsatisfied too, so it is filtered alongside the
		// injected deny rule. `arrayContaining` plus a length check (rather than
		// an ordered `toEqual`) because the rules are selected with no
		// `ORDER BY` — element order is Postgres row order, not test-defined.
		const meta = await decisionMeta(requestId);
		expect(meta?.labelFiltered).toEqual(expect.arrayContaining([ruleId, denyId]));
		expect((meta?.labelFiltered as unknown[]).length).toBe(2);
	});

	// Every rule written before D2 carries no requirement, and none of them may
	// change behaviour. This is the regression that says so.
	it('is unchanged for an unconditional rule', async () => {
		const domain = `plain${randomUUID().slice(0, 8)}.example`;
		const ruleId = await seedRule(db, { pattern: domain, priority: 10, tiers: ['request'] });

		// A label asserted on this domain but referenced by no rule: labels being
		// present must not change behaviour for a rule that never required one —
		// otherwise "labels asserted but no rule references them" is untested.
		const labelId = await createLabel(db, {
			key: `unused-${randomUUID().slice(0, 8)}`,
			description: null
		});
		createdLabelIds.push(labelId);
		const { principalId } = await createApiClient(db, {
			scopes: ['facts:write'],
			staffId: await seedStaff(db),
			labelIds: [labelId]
		});
		createdClientIds.push(principalId);
		await db.insert(domainLabel).values({ pattern: domain, labelId, assertedBy: principalId });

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

/**
 * Spec §6.5 through the real path: the fact is asserted by a real client, the
 * decision runs inside `verifyRequest`, and the assertion is on the *grant's*
 * tiers — the access actually handed over, past `honouredTiers`, past the
 * request's own set and past §10.1's `scopeNeedsAHuman`.
 *
 * Both halves request `['request']`, so the request's set is not what limits
 * the outcome. Before the tier ceiling the retracted half granted `['request']`
 * while the asserted half granted nothing: the retraction was the thing that
 * widened.
 */
describe('a retraction does not widen the tier axis (spec §6.5)', () => {
	async function narrowAboveBroad() {
		const { domain, key, labelId, client } = await labelledDomain();

		// `labelledDomain`'s own rule is p10 with tiers ['request']; this case
		// needs the narrow rule to permit *less* than the broad one, which is the
		// inverted configuration §6.5 records. Replace it rather than add to it.
		await db.delete(accessRule);
		const narrowId = await seedRule(db, {
			pattern: domain,
			priority: 10,
			tiers: [],
			requiredLabelId: labelId
		});
		const broadId = await seedRule(db, { pattern: domain, priority: 20, tiers: ['request'] });

		return { domain, key, client, narrowId, broadId };
	}

	// A blanket alone: a named document above the narrow rule's empty set would
	// send the request to a person, and this is about the blanket's tiers.
	async function approvedTiers(domain: string) {
		const { magicLinkToken } = await submitFrom(domain, ['request'], []);
		const outcome = await verify(magicLinkToken);

		expect(outcome.ok && outcome.status).toBe('approved');
		return grantTiers(db, (outcome as { grantId: string }).grantId);
	}

	it('grants no blanket while the label is asserted', async () => {
		const { domain, key, client } = await narrowAboveBroad();
		await assertFacts(db, { ...client, pattern: domain, labelKeys: [key] });

		expect(await approvedTiers(domain)).toEqual([]);
	});

	it('grants no blanket once the label is retracted', async () => {
		const { domain, key, client, narrowId, broadId } = await narrowAboveBroad();
		await assertFacts(db, { ...client, pattern: domain, labelKeys: [key] });
		// A retraction is an empty set for a pattern the token has authority over
		// — the CRM-syncs-nothing shape §6.2 names, arriving on the tier axis.
		await assertFacts(db, { ...client, pattern: domain, labelKeys: [] });

		expect(await approvedTiers(domain)).toEqual([]);

		// The broad rule still decided — §6.1's fall-through is intact — and the
		// filtered rule is still named, so the clamp is reconstructible from the
		// event alone.
		const { requestId, magicLinkToken } = await submitFrom(domain, ['request'], []);
		await verify(magicLinkToken);
		expect(await decisionMeta(requestId)).toMatchObject({
			ruleId: broadId,
			labelFiltered: [narrowId]
		});
	});

	// The other direction, unchanged: when the label *earns* the wider set, the
	// retraction narrows and the broad rule's own tiers stand.
	it('still hands out the broad rule tiers when the label earned more, not less', async () => {
		const { domain, key, labelId, client } = await labelledDomain();
		await db.delete(accessRule);
		await seedRule(db, {
			pattern: domain,
			priority: 10,
			tiers: ['request', 'nda'],
			requiredLabelId: labelId
		});
		await seedRule(db, { pattern: domain, priority: 20, tiers: ['request'] });

		await assertFacts(db, { ...client, pattern: domain, labelKeys: [key] });
		expect(await approvedTiers(domain)).toEqual(['request']);

		await assertFacts(db, { ...client, pattern: domain, labelKeys: [] });
		expect(await approvedTiers(domain)).toEqual(['request']);
	});
});
