import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { createGroup, setDocumentGroups, updateGroup } from '../../src/lib/server/access/groups';
import { grantedDocuments, mayDownload } from '../../src/lib/server/access/grants';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import {
	accessGrant,
	accessGrantAcceptance,
	accessGroup,
	document,
	documentCategory,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	setting,
	staffUser
} from '../../src/lib/server/db/schema';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { recordRequirements } from '../../src/lib/server/nda/requirements';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { createVersion, publishVersion, setVersionBody } from '../../src/lib/server/nda/templates';
import {
	seedAgreement,
	seedDocument,
	seedGrant,
	seedRequester,
	seedStaff
} from '../setup/fixtures';

/** Who the configuration this file writes is recorded against: a staff id the log only stores. */
const BY = { staffId: '00000000-0000-4000-8000-00000000b0b0' };

const LOCALES = ['de', 'en'];
const options = { locales: LOCALES };

let db: Db;
let close: () => Promise<void>;

let requesterId: string;
let staffId: string;
let documentId: string;
let grantId: string;
let groupId: string;
let acme: string;
let acmeVersionId: string;
let acmeSha: string;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

/**
 * Every row this file inserts, so cleanup can delete exactly those. What used
 * to stand here was a table-wide `reset()`: it emptied `staff_user`,
 * `api_token`, `api_token_read`, `api_token_label` and `domain_label` — tables
 * this file never writes — and so depended on no *other* file having left a
 * row referencing one of them. `api_token.created_by`, `api_token_read
 * .token_id` and `domain_label.asserted_by` all have no cascade, and finding
 * the delete order that satisfied them took three order-dependent failures
 * during D2. Scoping the deletes retires the whole class: one new NO ACTION
 * foreign key onto `api_token` or `staff_user` can no longer reach a row here.
 */
const created = {
	grants: [] as string[],
	documents: [] as string[],
	groups: [] as string[],
	requesters: [] as string[],
	staff: [] as string[],
	templates: [] as string[]
};

async function newAgreement(
	slug: string
): Promise<{ templateId: string; versionId: string; sha256: string }> {
	const agreement = await seedAgreement(db, { slug, locales: LOCALES });
	created.templates.push(agreement.templateId);
	return agreement;
}

async function newDocument(slug: string, tier: 'request' | 'nda'): Promise<string> {
	const id = await seedDocument(db, { slug, tier });
	created.documents.push(id);
	return id;
}

async function newGroup(slug: string, position: number, ndaTemplateId?: string): Promise<string> {
	const id = await createGroup(db, { slug, position, ndaTemplateId: ndaTemplateId ?? null }, BY);
	created.groups.push(id);
	return id;
}

/**
 * The two keys `grants.ts` reads on every evaluation — `defaultTemplateId` and
 * `acceptanceScope`. `setting` is one global table with no per-test axis to
 * scope by, and `setting.test.ts` and `nda-grants.test.ts` both leave rows in
 * it, so this file establishes its own precondition rather than inheriting one.
 * By key, though, not by emptying the table: the old `reset()` deleted every
 * other suite's settings too.
 */
async function clearNdaSettings(): Promise<void> {
	await db
		.delete(setting)
		.where(inArray(setting.key, [defaultTemplateSetting.key, acceptanceScopeSetting.key]));
}

/**
 * Children before parents, every clause bounded by an id above. The order is
 * still load-bearing, so each step names the constraint that pins it:
 *
 * - `access_grant_acceptance.acceptance_id` is RESTRICT, so those rows go
 *   before the acceptances they point at;
 * - `nda_acceptance.version_id` is RESTRICT, so acceptances go before the
 *   versions;
 * - `nda_template_version.template_id` is RESTRICT too — a version does *not*
 *   cascade with its template, which is what the first run of this cleanup
 *   found the expensive way (23001, `nda_template_version_template_id_…_fk`);
 * - `access_grant_group.group_id` and `access_grant_nda.nda_template_id` are
 *   RESTRICT, so the grants go before both groups and templates;
 * - `access_group.nda_template_id` is RESTRICT, so groups go before templates.
 *
 * Everything else in the graph hangs off those by CASCADE — grant tiers and
 * documents, document translations and files, template translations and
 * version bodies.
 */
async function cleanUp(): Promise<void> {
	await db
		.delete(accessGrantAcceptance)
		.where(inArray(accessGrantAcceptance.grantId, created.grants));
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, created.requesters));
	await db.delete(accessGrant).where(inArray(accessGrant.id, created.grants));

	// `seedDocument` mints a category per document and returns only the
	// document, so read the parents back rather than reconstructing the
	// fixture's `cat-<slug>` convention here.
	const categories = await db
		.select({ id: document.categoryId })
		.from(document)
		.where(inArray(document.id, created.documents));
	await db.delete(document).where(inArray(document.id, created.documents));
	await db.delete(documentCategory).where(
		inArray(
			documentCategory.id,
			categories.map((row) => row.id)
		)
	);

	await db.delete(accessGroup).where(inArray(accessGroup.id, created.groups));
	await db
		.delete(ndaTemplateVersion)
		.where(inArray(ndaTemplateVersion.templateId, created.templates));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, created.templates));
	await db.delete(requester).where(inArray(requester.id, created.requesters));
	await db.delete(staffUser).where(inArray(staffUser.id, created.staff));

	await clearNdaSettings();
	for (const ids of Object.values(created)) ids.length = 0;
}

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	await clearNdaSettings();

	({
		templateId: acme,
		versionId: acmeVersionId,
		sha256: acmeSha
	} = await newAgreement(`acme-${randomUUID().slice(0, 8)}`));

	requesterId = await seedRequester(db);
	created.requesters.push(requesterId);
	staffId = await seedStaff(db);
	created.staff.push(staffId);

	// Path 1 of §7.3: tiers {request}, no requirements, clock already running.
	documentId = await newDocument(`pack-${randomUUID().slice(0, 8)}`, 'request');
	grantId = await seedGrant(db, { requesterId });
	created.grants.push(grantId);
	await setGrantTiers(db, grantId, ['request']);

	groupId = await newGroup(`acme-${randomUUID().slice(0, 8)}`, 0);
});

afterEach(async () => {
	await cleanUp();
});

/** Puts the document in a group that carries the agreement. */
async function gateTheDocument(): Promise<void> {
	await updateGroup(
		db,
		groupId,
		{
			slug: `acme-${randomUUID().slice(0, 8)}`,
			position: 0,
			ndaTemplateId: acme
		},
		BY
	);
	await setDocumentGroups(db, documentId, [groupId]);
}

describe('live delivery', () => {
	it('stops delivering a document that gains an agreement after approval', async () => {
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);

		await gateTheDocument();

		// The operator's protective action takes effect the same day, not in ninety.
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('keeps delivering when the grant records a waiver for that agreement', async () => {
		// A recorded waiver is the grant's answer to a requirement the document
		// still carries. An omitted requirement would be silently re-imposed here,
		// which is what would make the bypass useless.
		await gateTheDocument();
		await recordRequirements(
			db,
			grantId,
			[{ templateId: acme, disposition: 'waived', reason: 'paper' }],
			staffId,
			{ locales: LOCALES }
		);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('keeps delivering when the requester holds a valid acceptance', async () => {
		await gateTheDocument();
		await recordAcceptance(db, {
			requesterId,
			versionId: acmeVersionId,
			typedName: 'A',
			sha256: acmeSha,
			ip: null,
			ua: null,
			locales: LOCALES
		});

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('stays gated when only one of the document’s groups carries an agreement', async () => {
		// What makes the free probe safe. It reads the folded `groupTemplateIds`,
		// which for a document in two groups is `[acme, null]`; asking whether
		// *every* entry is non-null rather than whether *any* is reads that as
		// ungated and hands over a document behind an unsigned agreement. Filing
		// a gated document into one further ordinary group is all it would take.
		await gateTheDocument();

		const plain = await newGroup(`plain-${randomUUID().slice(0, 8)}`, 1);
		await setDocumentGroups(db, documentId, [groupId, plain]);

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('requires every agreement the document’s groups carry, whichever row came first', async () => {
		// §4.4's union, asked at delivery rather than at approval. The group joins
		// multiply the document once per membership, so a fold that kept one row's
		// template would deliver behind a single signature — and the approver's
		// `proposeRequirements` coverage cannot see it, because delivery derives
		// its rows from `conferredSelect` rather than from `scopedDocuments`.
		//
		// Both single-waiver cases are asserted rather than one, because which
		// membership Postgres returns first is not fixed: a test that waives only
		// the agreement the fold happened to keep passes while the other one is
		// being dropped.
		const bosch = await newAgreement(`bosch-${randomUUID().slice(0, 8)}`);
		const boschGroup = await newGroup(`bosch-${randomUUID().slice(0, 8)}`, 1, bosch.templateId);

		await gateTheDocument();
		await setDocumentGroups(db, documentId, [groupId, boschGroup]);

		const waive = async (...templateIds: string[]): Promise<void> => {
			const choices = templateIds.map((templateId) => ({
				templateId,
				disposition: 'waived' as const,
				reason: 'paper'
			}));

			await recordRequirements(db, grantId, choices, staffId, { locales: LOCALES });
		};

		await waive(acme);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);

		await waive(bosch.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);

		await waive(acme, bosch.templateId);
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(true);
	});

	it('covers the requirement with the version locale-completeness chose, not the newest one', async () => {
		// `effectiveVersion` tests completeness on `(version_id, locale)` and
		// reads the bodies afterwards, for the winning version alone — which is
		// what keeps a table scan's worth of contract text off this path. The
		// split is equivalent only while that second read is keyed on the
		// *winner*: keyed on the newest candidate it hands back version 2's text
		// under version 1's id, and `recordAcceptance` then refuses the exact
		// body the click-through rendered.
		const withFrench = [...LOCALES, 'fr'];

		// Version 1 gains a French body, version 2 never gets one — so with `fr`
		// enabled the older version stays in force despite version 2 being newer
		// and published.
		await setVersionBody(db, acmeVersionId, 'fr', '# acme-fr\n\nBody.');

		const two = await createVersion(db, acme);
		await setVersionBody(db, two.versionId, 'de', '# Zwei');
		await setVersionBody(db, two.versionId, 'en', '# Two');
		await publishVersion(db, two.versionId, LOCALES);

		await gateTheDocument();

		// `acmeSha` is version 1's body hash, which is what the record pins; this
		// call resolving rather than throwing `VersionMoved` is the assertion.
		await recordAcceptance(db, {
			requesterId,
			versionId: acmeVersionId,
			typedName: 'A',
			sha256: acmeSha,
			ip: null,
			ua: null,
			locales: withFrench
		});

		expect(await mayDownload(db, requesterId, documentId, { locales: withFrench })).toBe(true);

		// §6.2, and the other half of the same selection: drop `fr` and version 2
		// becomes effective, so an acceptance of version 1 stops covering the
		// requirement — without anybody revoking anything.
		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('stops delivering a document moved to the nda tier', async () => {
		// Path 3, and the one that reverses a guarantee Phase 2 shipped on purpose:
		// grants.ts states that the tier filter is applied at query time "so a
		// document moved from request to nda must stop being downloadable
		// immediately, without anybody remembering to revisit existing grants".
		await defaultTemplateSetting.set(db, acme);
		await setGrantTiers(db, grantId, ['request', 'nda']);
		await db.update(document).set({ tier: 'nda' }).where(eq(document.id, documentId));

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('refuses an nda-tier document when no default agreement is configured', async () => {
		// §4.4 fails closed: an ungated nda-tier document is the one outcome the
		// resolution rule exists to prevent.
		await setGrantTiers(db, grantId, ['request', 'nda']);
		await db.update(document).set({ tier: 'nda' }).where(eq(document.id, documentId));

		expect(await mayDownload(db, requesterId, documentId, options)).toBe(false);
	});

	it('never adds a document the grant did not already cover', async () => {
		// The invariant, stated as a test: live evaluation may only narrow.
		const unrelated = await newDocument(`unrelated-${randomUUID().slice(0, 8)}`, 'nda');
		const before = (await grantedDocuments(db, requesterId, options)).map((row) => row.documentId);

		await recordRequirements(db, grantId, [], staffId, { locales: LOCALES });
		const after = (await grantedDocuments(db, requesterId, options)).map((row) => row.documentId);

		expect(after.every((id) => before.includes(id))).toBe(true);
		expect(after).not.toContain(unrelated);
	});
});
