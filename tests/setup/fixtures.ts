import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantNda,
	accessGroup,
	accessRequest,
	accessRule,
	document,
	documentCategory,
	documentGroup,
	documentTranslation,
	ndaTemplate,
	ndaTemplateVersion,
	staffUser,
	requester
} from '../../src/lib/server/db/schema';
import { setRuleTiers } from '../../src/lib/server/access/scope';
import {
	createTemplate,
	createVersion,
	publishVersion,
	setVersionBody
} from '../../src/lib/server/nda/templates';
import type { Db } from '../../src/lib/server/db';

export async function seedDocument(
	db: Db,
	input: { slug: string; tier: 'public' | 'request' | 'nda'; status?: 'draft' | 'published' }
): Promise<string> {
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `cat-${input.slug}`, position: 0 })
		.returning({ id: documentCategory.id });

	const [row] = await db
		.insert(document)
		.values({
			slug: input.slug,
			categoryId: category!.id,
			tier: input.tier,
			status: input.status ?? 'published'
		})
		.returning({ id: document.id });

	return row!.id;
}

export async function seedRequester(db: Db, input: { email?: string } = {}): Promise<string> {
	const email = input.email ?? `requester-${randomUUID()}@fixture.example`;
	const [row] = await db
		.insert(requester)
		.values({
			email,
			name: 'Fixture Requester',
			company: 'Fixture GmbH',
			companyDomain: email.split('@')[1]!,
			locale: 'de'
		})
		.returning({ id: requester.id });

	return row!.id;
}

/**
 * A live grant by default: a requester, and an expiry far enough out that a
 * test asserting on scope never trips over the clock. Pass `expiresAt: null`
 * (with an `acceptanceDueAt`) to seed an inert grant instead, without
 * hand-rolling one.
 */
export async function seedGrant(
	db: Db,
	input: {
		requesterId?: string;
		expiresAt?: Date | null;
		termDays?: number;
		acceptanceDueAt?: Date | null;
	} = {}
): Promise<string> {
	const requesterId = input.requesterId ?? (await seedRequester(db));
	const [row] = await db
		.insert(accessGrant)
		.values({
			requesterId,
			requestId: null,
			termDays: input.termDays ?? 30,
			expiresAt:
				'expiresAt' in input ? input.expiresAt : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
			acceptanceDueAt: input.acceptanceDueAt ?? null
		})
		.returning({ id: accessGrant.id });

	return row!.id;
}

/** An approver, for the columns that record who decided something. */
export async function seedStaff(db: Db): Promise<string> {
	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email: `approver-${randomUUID()}@matchory.example`,
			name: 'An Approver',
			role: 'approver'
		})
		.returning({ id: staffUser.id });

	return row!.id;
}

/**
 * A grant waiting on an acceptance: no expiry, a deadline, and its frozen
 * requirement set. The pairing is what `access_grant_inert_check` enforces, so
 * building one by hand is how a test comes to describe a grant the database
 * would refuse.
 */
export async function seedInertGrant(
	db: Db,
	input: { requesterId: string; requires: readonly string[]; dueInDays?: number }
): Promise<string> {
	const [row] = await db
		.insert(accessGrant)
		.values({
			requesterId: input.requesterId,
			termDays: 30,
			expiresAt: null,
			acceptanceDueAt: new Date(Date.now() + (input.dueInDays ?? 14) * 86_400_000)
		})
		.returning({ id: accessGrant.id });

	for (const ndaTemplateId of input.requires) {
		await db.insert(accessGrantNda).values({
			grantId: row!.id,
			ndaTemplateId,
			disposition: 'required'
		});
	}

	return row!.id;
}

/**
 * Puts a document behind `templateId` into the grant's scope: a published
 * document in a group that carries the agreement. What a grant owes follows the
 * current mapping (`owedAgreements`, AGREEMENT-OWED-VS-GATE), so a `required`
 * row with no document asking for the agreement owes nothing; this is the
 * mapping a recorded requirement stands for. The rows are returned for the
 * caller's cleanup, and the group must go before the template (RESTRICT).
 */
export async function gateGrantBehind(
	db: Db,
	input: { grantId: string; templateId: string }
): Promise<{ groupId: string; documentId: string; categoryId: string }> {
	const suffix = randomUUID().slice(0, 8);
	const [group] = await db
		.insert(accessGroup)
		.values({ slug: `gate-${suffix}`, position: 0, ndaTemplateId: input.templateId })
		.returning({ id: accessGroup.id });
	const documentId = await seedDocument(db, { slug: `gated-${suffix}`, tier: 'request' });
	const [doc] = await db
		.select({ categoryId: document.categoryId })
		.from(document)
		.where(inArray(document.id, [documentId]));
	await db.insert(documentGroup).values({ documentId, groupId: group!.id });
	await db.insert(accessGrantDocument).values({ grantId: input.grantId, documentId });
	return { groupId: group!.id, documentId, categoryId: doc!.categoryId };
}

/**
 * A verified request. `unverified` is deliberately not the default shape:
 * `access_request_verification_check` makes the two states mutually exclusive,
 * so a request carrying a requester is the one a scope set can hang off.
 */
export async function seedRequest(
	db: Db,
	input: { requesterId?: string; status?: string } = {}
): Promise<string> {
	const requesterId = input.requesterId ?? (await seedRequester(db));
	const [row] = await db
		.insert(accessRequest)
		.values({ requesterId, status: input.status ?? 'pending' })
		.returning({ id: accessRequest.id });

	return row!.id;
}

/**
 * A rule and the tier set that scopes it. The two are one fact — a rule with no
 * tiers auto-approves no blanket — so seeding them apart is how a fixture comes
 * to describe a rule an operator could not have created.
 */
export async function seedRule(
	db: Db,
	input: {
		pattern: string;
		action?: string;
		priority?: number;
		tiers?: readonly string[];
		requiredLabelId?: string;
	}
): Promise<string> {
	const [row] = await db
		.insert(accessRule)
		.values({
			pattern: input.pattern,
			action: input.action ?? 'auto_approve',
			priority: input.priority ?? 100,
			requiredLabelId: input.requiredLabelId ?? null
		})
		.returning({ id: accessRule.id });

	if (input.tiers) await setRuleTiers(db, row!.id, input.tiers);

	return row!.id;
}

/**
 * A template with one published, locale-complete version — the shape every
 * later task's tests need and the only one a requester can ever be asked to
 * sign. Returns the hash so a test can pin what the form rendered.
 */
export async function seedAgreement(
	db: Db,
	input: { slug: string; locales: readonly string[] }
): Promise<{ templateId: string; versionId: string; sha256: string }> {
	const templateId = await createTemplate(db, { slug: input.slug });
	const { versionId } = await createVersion(db, templateId);

	let sha256 = '';
	for (const locale of input.locales) {
		({ sha256 } = await setVersionBody(db, versionId, locale, `# ${input.slug}\n\nBody.`));
	}

	await publishVersion(db, versionId, input.locales);
	return { templateId, versionId, sha256 };
}

/** `n` days from now, the offset every expiry fixture is written in terms of. */
export function inDays(n: number): Date {
	return new Date(Date.now() + n * 24 * 60 * 60 * 1000);
}

/**
 * Rows a test created, so its cleanup can name them.
 *
 * The ordering knowledge lives here rather than in each file: `access_grant_nda`
 * references both a grant and a template, and `nda_template_version.template_id`
 * is ON DELETE RESTRICT — a version left behind fails a *later* file's template
 * cleanup, not the one that leaked it, which is the shape CLAUDE.md records
 * costing three sessions.
 */
export class SeededRows {
	readonly grants: string[] = [];
	readonly requesters: string[] = [];
	readonly templates: string[] = [];
	readonly documents: string[] = [];
	readonly categories: string[] = [];
	readonly groups: string[] = [];

	async cleanUp(db: Db): Promise<void> {
		if (this.grants.length > 0) {
			await db.delete(accessGrantNda).where(inArray(accessGrantNda.grantId, this.grants));
			await db.delete(accessGrant).where(inArray(accessGrant.id, this.grants));
		}
		// Before the templates: `access_group.nda_template_id` is RESTRICT.
		if (this.groups.length > 0) {
			await db.delete(accessGroup).where(inArray(accessGroup.id, this.groups));
		}
		if (this.templates.length > 0) {
			await db
				.delete(ndaTemplateVersion)
				.where(inArray(ndaTemplateVersion.templateId, this.templates));
			await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, this.templates));
		}
		if (this.documents.length > 0) {
			await db
				.delete(documentTranslation)
				.where(inArray(documentTranslation.documentId, this.documents));
			await db.delete(document).where(inArray(document.id, this.documents));
		}
		if (this.categories.length > 0) {
			await db.delete(documentCategory).where(inArray(documentCategory.id, this.categories));
		}
		if (this.requesters.length > 0) {
			await db.delete(requester).where(inArray(requester.id, this.requesters));
		}
	}
}

/**
 * A live grant requiring one agreement that is renderable in `locales` today.
 *
 * The starting point for both of §4's drifts: retire its versions, or ask
 * `blockedGrants` for a locale set the version has no body for. A grant cannot
 * be *created* blocked — `recordRequirements` refuses that — so a test for the
 * blocked reading has to build a healthy one and then break the world around it.
 */
export async function seedGrantRequiringAgreement(
	db: Db,
	seeded: SeededRows,
	input: { locales: readonly string[]; slug?: string }
): Promise<{ grantId: string; templateId: string }> {
	const { templateId } = await seedAgreement(db, {
		slug: input.slug ?? `blocked-${randomUUID().slice(0, 8)}`,
		locales: input.locales
	});
	seeded.templates.push(templateId);

	const requesterId = await seedRequester(db, { email: `blocked-${randomUUID()}@blocked.example` });
	seeded.requesters.push(requesterId);

	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
	seeded.grants.push(grantId);

	const gate = await gateGrantBehind(db, { grantId, templateId });
	seeded.groups.push(gate.groupId);
	seeded.documents.push(gate.documentId);
	seeded.categories.push(gate.categoryId);

	return { grantId, templateId };
}
