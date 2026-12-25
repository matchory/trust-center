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
	documentFile,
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

/** For writes that record a staff event: the log stores the id and references nothing. */
export const BY = { staffId: '00000000-0000-4000-8000-00000000b0b0' };

export async function seedDocument(
	db: Db,
	input: {
		slug: string;
		tier: 'public' | 'request' | 'nda';
		status?: 'draft' | 'published';
		file?: boolean;
	}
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

	if (input.file ?? true) await seedDocumentFile(db, row!.id);
	return row!.id;
}

export async function seedDocumentFile(db: Db, documentId: string): Promise<void> {
	await db.insert(documentFile).values({
		documentId,
		locale: 'de',
		version: 1,
		storageKey: `fixture-${randomUUID()}`,
		sha256: 'a'.repeat(64),
		sizeBytes: 1,
		filename: 'fixture.pdf',
		contentType: 'application/pdf',
		isCurrent: true
	});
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

export async function seedStaff(db: Db, role: 'admin' | 'approver' = 'approver'): Promise<string> {
	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email: `approver-${randomUUID()}@matchory.example`,
			name: 'An Approver',
			role
		})
		.returning({ id: staffUser.id });

	return row!.id;
}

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
 * Without a published document asking for the agreement, a `required` row owes nothing. In cleanup,
 * the group goes before the template (RESTRICT).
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

export function inDays(n: number): Date {
	return new Date(Date.now() + n * 24 * 60 * 60 * 1000);
}

/** A leftover version (RESTRICT) fails a later file's cleanup, not the one that leaked it. */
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

/** For a blocked grant, break this one's agreement: `recordRequirements` refuses to make one. */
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
