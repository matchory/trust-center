import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { domainLabel, label, servicePrincipalLabel } from '../../src/lib/server/db/schema';
import { queryEvents } from '../../src/lib/server/audit';
import { createLabel, labelsByKey } from '../../src/lib/server/access/labels';
import {
	assertFacts,
	deleteFact,
	LabelNotPermitted,
	readFacts,
	UnknownLabel
} from '../../src/lib/server/api/facts';
import { createApiClient, deleteApiClients, type TestClient } from '../helpers/api-client';
import { rejectionCause } from '../helpers/db';
import { seedStaff } from '../setup/fixtures';

/** Who the configuration this file writes is recorded against: a staff id the log only stores. */
const BY = { staffId: '00000000-0000-4000-8000-00000000b0b0' };

let db: Db;
let close: () => Promise<void>;

// Every label and client this file creates, so `afterAll` can remove exactly
// what it added. `domain_label.asserted_by` and `service_principal.created_by_staff_id` both
// reference rows this file mints with no cascade, and other suites' resets
// (e.g. `nda-delivery.test.ts`) delete `staff_user` unscoped — a
// left-behind row here is what turned that delete into a 23503 last time.
const createdLabelIds: string[] = [];
const createdClientIds: string[] = [];

beforeAll(() => {
	// `TEST_DATABASE_URL`, not `DATABASE_URL`: the global setup mints a fresh
	// database per run and puts it here. Every integration file opens it this way.
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Children before parents: facts before the clients/labels they reference.
	await db.delete(domainLabel).where(inArray(domainLabel.labelId, createdLabelIds));
	await deleteApiClients(db, createdClientIds);
	await db.delete(label).where(inArray(label.id, createdLabelIds));
	await close();
});

/** An API client scoped to the labels named, and the keys it may assert. */
type Caller = Pick<TestClient, 'principalId' | 'credentialId'>;

async function scopedClient(keys: string[]): Promise<{ caller: Caller; keys: string[] }> {
	const suffix = randomUUID().slice(0, 8);
	const scoped = keys.map((key) => `${key}-${suffix}`);
	const labelIds = [];
	for (const key of scoped) labelIds.push(await createLabel(db, { key, description: null }, BY));
	createdLabelIds.push(...labelIds);

	const { principalId, credentialId } = await createApiClient(db, {
		scopes: ['facts:write'],
		staffId: await seedStaff(db),
		labelIds
	});
	createdClientIds.push(principalId);

	return { caller: { principalId, credentialId }, keys: scoped };
}

describe('assertFacts', () => {
	it('asserts a label and reports the resulting set', async () => {
		const { caller, keys } = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		const result = await assertFacts(db, { ...caller, pattern, labelKeys: keys });

		expect(result).toEqual({ pattern, labels: keys });
		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: keys });
	});

	it('is idempotent — the same PUT twice writes one row and one event', async () => {
		const { caller, keys } = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, { ...caller, pattern, labelKeys: keys });
		await assertFacts(db, { ...caller, pattern, labelKeys: keys });

		const rows = await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern));
		expect(rows).toHaveLength(1);

		const asserted = await queryEvents(db, {
			action: 'api.fact.asserted',
			actorId: caller.principalId
		});
		expect(asserted).toHaveLength(1);

		// A no-op second PUT must not narrate a retraction either — nothing left
		// the set, so nothing transitioned on that side.
		const retracted = await queryEvents(db, {
			action: 'api.fact.retracted',
			actorId: caller.principalId
		});
		expect(retracted).toHaveLength(0);
	});

	it('retracts a label the caller stopped sending', async () => {
		const { caller, keys } = await scopedClient(['customer', 'partner']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, { ...caller, pattern, labelKeys: keys });
		const result = await assertFacts(db, { ...caller, pattern, labelKeys: [keys[0]!] });

		expect(result.labels).toEqual([keys[0]]);

		const events = await queryEvents(db, {
			action: 'api.fact.retracted',
			actorId: caller.principalId
		});
		expect(events).toHaveLength(1);
		expect(events[0]?.actorType).toBe('service');
		// The whole point of Important 1: a retracted event must carry the same
		// `label` in `meta` an asserted event does, not just the pattern.
		expect(events[0]?.meta).toEqual({ pattern, label: keys[1] });
	});

	// Spec §5.3's whole point: a declarative PUT and a scoped client contradict
	// each other without this bound.
	it('leaves a label outside the client authority standing, and still reports it', async () => {
		const outsider = await scopedClient(['partner']);
		const insider = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, {
			...outsider.caller,
			pattern,
			labelKeys: outsider.keys
		});

		const result = await assertFacts(db, {
			...insider.caller,
			pattern,
			labelKeys: insider.keys
		});

		expect(new Set(result.labels)).toEqual(new Set([...insider.keys, ...outsider.keys]));
	});

	// The CRM-syncs-an-empty-set scenario the declarative design is built
	// around: a domain that no longer matches anything the caller tracks.
	it('retracts every label within authority when the caller declares an empty set, leaving the rest', async () => {
		const outsider = await scopedClient(['partner']);
		const insider = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await assertFacts(db, { ...outsider.caller, pattern, labelKeys: outsider.keys });
		await assertFacts(db, { ...insider.caller, pattern, labelKeys: insider.keys });

		const result = await assertFacts(db, { ...insider.caller, pattern, labelKeys: [] });

		expect(result).toEqual({ pattern, labels: outsider.keys });
		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: outsider.keys });
	});

	it('refuses an unknown label without writing anything', async () => {
		const { caller, keys } = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await expect(
			assertFacts(db, { ...caller, pattern, labelKeys: [...keys, 'no-such-label'] })
		).rejects.toBeInstanceOf(UnknownLabel);

		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });
	});

	// Ruling B. Silently dropping it would let a CRM believe it set a label
	// while nothing ever said otherwise — spec §12.1's hardest failure to notice.
	it('refuses a known label the client may not assert, without writing anything', async () => {
		const other = await scopedClient(['partner']);
		const { caller, keys } = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;

		await expect(
			assertFacts(db, { ...caller, pattern, labelKeys: [...keys, other.keys[0]!] })
		).rejects.toBeInstanceOf(LabelNotPermitted);

		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });
	});
});

describe('deleteFact', () => {
	it('deletes a fact and records a staff actor', async () => {
		const { caller, keys } = await scopedClient(['customer']);
		const pattern = `*.${randomUUID().slice(0, 8)}.example`;
		await assertFacts(db, { ...caller, pattern, labelKeys: keys });

		const [row] = await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern));
		const staffId = await seedStaff(db);

		expect(await deleteFact(db, { id: row!.id, staffId })).toBe(true);
		expect(await readFacts(db, pattern)).toEqual({ pattern, labels: [] });

		// Controller ruling on this task: all three fact events name the
		// *label* as their subject (never the `domain_label` row), so a
		// label's history stays whole under `queryEvents`'s
		// `(subjectType, subjectId)` filter. `deleteFact` returns the deleted
		// row's `labelId` rather than requiring a second lookup here.
		const labelId = (await labelsByKey(db, keys)).get(keys[0]!)!;
		const [event] = await queryEvents(db, { action: 'api.fact.deleted', subjectId: labelId });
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

// The lookup matches stored patterns by equality against lowercase candidates,
// so a pattern written any other way would stop matching without a word. The
// writer normalises; the database refuses whatever did not come through it.
describe('domain_label.pattern', () => {
	it.each(['Acme.example', ' acme.example', 'acme.example '])(
		'refuses %j, which is not in normal form',
		async (pattern) => {
			const { caller } = await scopedClient(['normal']);
			const [held] = await db
				.select({ labelId: servicePrincipalLabel.labelId })
				.from(servicePrincipalLabel)
				.where(eq(servicePrincipalLabel.principalId, caller.principalId));
			const row = { labelId: held!.labelId, assertedBy: caller.principalId };

			// The same fact in normal form is accepted, so the refusal is the spelling's.
			await db.insert(domainLabel).values({ ...row, pattern: pattern.trim().toLowerCase() });
			expect(await rejectionCause(db.insert(domainLabel).values({ ...row, pattern }))).toContain(
				'domain_label_pattern_normal'
			);
		}
	);
});
