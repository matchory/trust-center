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
import { ruleMatchedDomains } from '../../src/lib/server/nda/acceptance';
import { submitRequest } from '../../src/lib/server/access/submit';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { assertFacts } from '../../src/lib/server/rest/facts';
import { createLabel } from '../../src/lib/server/access/labels';
import { grantTiers } from '../../src/lib/server/access/scope';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { BY, seedRule, seedStaff } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
let docId: string;
const emails: string[] = [];

beforeAll(async () => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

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

// Only this file's rows: another file's client may have child rows, and nothing cascades.
const createdLabelIds: string[] = [];
const createdClientIds: string[] = [];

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
	await cleanUpMail();
	await db.delete(accessRule);
	await cleanupCreated();
	// Whole-tier grants: left behind, each covers every document a later file publishes.
	await db.delete(requester).where(inArray(requester.email, emails));
	const [doc] = await db
		.delete(documentTable)
		.where(eq(documentTable.id, docId))
		.returning({ categoryId: documentTable.categoryId });
	await db.delete(documentCategory).where(eq(documentCategory.id, doc!.categoryId));
	await close();
});

beforeEach(async () => {
	// `access_rule` first: `required_label_id` references `label` under RESTRICT.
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

		expect(await ruleMatchedDomains(db, [domain])).toEqual(new Set());
	});

	it('still widens for an unconditional auto_approve, which is every pre-D2 rule', async () => {
		const domain = `${randomUUID().slice(0, 8)}.example`;
		await db.insert(accessRule).values({ pattern: domain, action: 'auto_approve' });

		expect(await ruleMatchedDomains(db, [domain])).toEqual(new Set([domain]));
	});
});

async function labelledDomain() {
	const suffix = randomUUID().slice(0, 8);
	const domain = `d${suffix}.example`;
	const key = `customer-${suffix}`;

	const labelId = await createLabel(db, { key, description: null }, BY);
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
		origin: {}
	});
}

function verify(token: string) {
	return verifyRequest(db, {
		token,
		ip: null,
		ua: null,
		locale: 'de'
	});
}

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
		// Unordered: the rules are selected without an ORDER BY.
		const meta = await decisionMeta(requestId);
		expect(meta?.labelFiltered).toEqual(expect.arrayContaining([ruleId, denyId]));
		expect((meta?.labelFiltered as unknown[]).length).toBe(2);
	});

	it('is unchanged for an unconditional rule', async () => {
		const domain = `plain${randomUUID().slice(0, 8)}.example`;
		const ruleId = await seedRule(db, { pattern: domain, priority: 10, tiers: ['request'] });

		const labelId = await createLabel(
			db,
			{
				key: `unused-${randomUUID().slice(0, 8)}`,
				description: null
			},
			BY
		);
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

		const meta = await decisionMeta(requestId);
		expect(meta).toMatchObject({ ruleId });
		expect(meta).not.toHaveProperty('labelFiltered');
	});
});

describe('a retraction does not widen the tier axis (spec §6.5)', () => {
	async function narrowAboveBroad() {
		const { domain, key, labelId, client } = await labelledDomain();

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

	// No named document: one above the narrow rule's empty set would send the request to a person.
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
		await assertFacts(db, { ...client, pattern: domain, labelKeys: [] });

		expect(await approvedTiers(domain)).toEqual([]);

		const { requestId, magicLinkToken } = await submitFrom(domain, ['request'], []);
		await verify(magicLinkToken);
		expect(await decisionMeta(requestId)).toMatchObject({
			ruleId: broadId,
			labelFiltered: [narrowId]
		});
	});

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
