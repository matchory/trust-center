import { randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { eq, inArray } from 'drizzle-orm';
import { createGrant } from '../../src/lib/server/access/grants';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import {
	accessGrantDocument,
	accessGroup,
	document,
	documentCategory,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../../src/lib/server/db/schema';
import {
	accessCookiePath,
	createRequesterSession,
	REQUESTER_SESSION_COOKIE
} from '../../src/lib/server/identity/requester';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { inDays, seedAgreement, seedInertGrant } from '../setup/fixtures';
import { blankPdf } from './pdf';
import { storage } from './theme';
import type { Db } from '../../src/lib/server/db';

/**
 * A requester holding documents on the gated `/access` page, written straight
 * through the server modules so a spec can start where P4 starts: signed in,
 * some documents ready, some waiting on an agreement. Every slug and address
 * carries a per-call suffix, and `cleanupAccess` removes exactly what this
 * wrote, so two specs (or two workers) never meet.
 *
 * Here rather than in a spec because three files need it, and Playwright
 * refuses to let one spec import another.
 */
export interface AccessSeed {
	email: string;
	name: string;
	company: string;
	requesterId: string;
	categoryId: string;
	ready: { id: string; slug: string; fileId: string; title: string }[];
	waiting: { id: string; slug: string; title: string }[];
	templateId: string | null;
	agreementSlug: string;
	storageKeys: string[];
}

const TITLES = [
	{ en: 'Penetration test summary', de: 'Zusammenfassung des Penetrationstests' },
	{ en: 'Information security policy', de: 'Informationssicherheitsrichtlinie' },
	{ en: 'Business continuity plan', de: 'Notfallplan für den Geschäftsbetrieb' },
	{ en: 'Data processing agreement', de: 'Auftragsverarbeitungsvertrag' }
];

export async function seedAccess(
	db: Db,
	opts: { ready: number; waiting: number }
): Promise<AccessSeed> {
	const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
	const agreementSlug = `access-nda-${suffix}`;
	const email = `access-${suffix}@acme.example`;
	const storageKeys: string[] = [];

	const categoryId = await createCategory(db, { slug: `access-${suffix}`, position: 97 });

	const [person] = await db
		.insert(requester)
		.values({
			email,
			name: 'Julie Moreau',
			company: 'Acme Industrie SA',
			companyDomain: 'acme.example',
			locale: 'en'
		})
		.returning({ id: requester.id });
	const requesterId = person!.id;

	async function seedDocument(index: number, tier: 'request' | 'nda') {
		const slug = `access-${index}-${suffix}`;
		const titles = TITLES[index % TITLES.length]!;
		const id = await createDocument(db, { slug, categoryId, tier, position: index });
		await setDocumentTranslation(db, id, 'en', {
			title: titles.en,
			summary: 'Findings and remediation status from the independent test.'
		});
		await setDocumentTranslation(db, id, 'de', {
			title: titles.de,
			summary: 'Befunde und Stand der Behebung aus dem unabhängigen Test.'
		});
		await updateDocument(db, id, { status: 'published' });

		// A real PDF in both languages: the watermarker refuses anything else.
		const stored = await storage().put(newStorageKey(), await blankPdf(1));
		storageKeys.push(stored.key);
		let fileId = '';
		for (const locale of ['en', 'de']) {
			const added = await addDocumentFile(db, {
				documentId: id,
				locale,
				storageKey: stored.key,
				sha256: stored.sha256,
				sizeBytes: stored.size,
				filename: `${slug}.pdf`,
				contentType: 'application/pdf',
				validFrom: null,
				validUntil: null,
				uploadedByStaffId: null
			});
			if (locale === 'en') fileId = added;
		}
		return { id, slug, fileId, title: titles.en };
	}

	const ready = [];
	for (let index = 0; index < opts.ready; index++) ready.push(await seedDocument(index, 'request'));

	if (ready.length > 0) {
		await createGrant(db, {
			requesterId,
			requestId: null,
			documentIds: ready.map((doc) => doc.id),
			tiers: [],
			groupIds: [],
			termDays: 90,
			expiresAt: inDays(90),
			acceptanceDueAt: null
		});
	}

	const waiting = [];
	let templateId: string | null = null;
	if (opts.waiting > 0) {
		({ templateId } = await seedAgreement(db, {
			slug: agreementSlug,
			locales: ['de', 'en']
		}));
		await db.insert(ndaTemplateTranslation).values([
			{ templateId, locale: 'en', name: 'Mutual non-disclosure agreement', description: null },
			{
				templateId,
				locale: 'de',
				name: 'Gegenseitige Geheimhaltungsvereinbarung',
				description: null
			}
		]);

		const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
		// What a grant owes follows the documents' current agreements
		// (AGREEMENT-OWED-VS-GATE), so the waiting documents sit in a group that
		// carries this one. Request tier, so nothing turns on the deployment's
		// default agreement, which other specs set.
		const groupId = await createGroup(db, {
			slug: `access-gate-${suffix}`,
			position: 97,
			ndaTemplateId: templateId
		});
		for (let index = 0; index < opts.waiting; index++) {
			const doc = await seedDocument(opts.ready + index, 'request');
			await setDocumentGroups(db, doc.id, [groupId]);
			waiting.push({ id: doc.id, slug: doc.slug, title: doc.title });
			await db.insert(accessGrantDocument).values({ grantId, documentId: doc.id });
		}
	}

	return {
		email,
		name: 'Julie Moreau',
		company: 'Acme Industrie SA',
		requesterId,
		categoryId,
		ready,
		waiting,
		templateId,
		agreementSlug,
		storageKeys
	};
}

/**
 * Puts one of the seed's documents behind an agreement after its grant started,
 * as an operator filing it in another group does. Set on the seed, so
 * `cleanupAccess` removes the agreement and its group.
 */
export async function gateReadyDocument(
	db: Db,
	seed: AccessSeed,
	documentId: string
): Promise<void> {
	const { templateId } = await seedAgreement(db, {
		slug: seed.agreementSlug,
		locales: ['de', 'en']
	});
	await db.insert(ndaTemplateTranslation).values([
		{ templateId, locale: 'en', name: 'Mutual non-disclosure agreement', description: null },
		{
			templateId,
			locale: 'de',
			name: 'Gegenseitige Geheimhaltungsvereinbarung',
			description: null
		}
	]);
	const groupId = await createGroup(db, {
		slug: `gate-${seed.agreementSlug}`,
		position: 97,
		ndaTemplateId: templateId
	});
	await setDocumentGroups(db, documentId, [groupId]);
	seed.templateId = templateId;
}

/** Signs the seeded requester in at `/{locale}/access`, the path the real cookie is scoped to. */
export async function signInAs(
	db: Db,
	context: BrowserContext,
	requesterId: string,
	locale: string
): Promise<void> {
	const { token, expiresAt } = await createRequesterSession(db, { requesterId, ttlHours: 1 });
	await context.addCookies([
		{
			name: REQUESTER_SESSION_COOKIE,
			value: token,
			domain: 'localhost',
			path: accessCookiePath(locale),
			httpOnly: true,
			secure: true,
			sameSite: 'Lax',
			expires: Math.floor(expiresAt.getTime() / 1000)
		}
	]);
}

/**
 * Requester first: grants, sessions and acceptances go with it, and a grant
 * requiring the template must be gone before the template is. Documents take
 * their files, translations and grant rows with them.
 */
export async function cleanupAccess(db: Db, seed: AccessSeed): Promise<void> {
	await db.delete(requester).where(eq(requester.id, seed.requesterId));
	if (seed.templateId) {
		// The group carrying it first: `access_group.nda_template_id` is RESTRICT.
		await db.delete(accessGroup).where(eq(accessGroup.ndaTemplateId, seed.templateId));
		await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, seed.templateId));
		await db.delete(ndaTemplate).where(eq(ndaTemplate.id, seed.templateId));
	}
	const ids = [...seed.ready, ...seed.waiting].map((doc) => doc.id);
	if (ids.length > 0) await db.delete(document).where(inArray(document.id, ids));
	await db.delete(documentCategory).where(eq(documentCategory.id, seed.categoryId));
	for (const key of seed.storageKeys) await storage().delete(key);
}

/**
 * Publishes one gated document and returns its undo. The request form is
 * offered only while something is requestable, and nothing in the `app`
 * project promises that, so a spec that fills the form publishes its own. The
 * undo assumes the spec asks by tier, as "everything" does: no scope row then
 * names the document.
 */
export async function publishRequestableDocument(db: Db): Promise<() => Promise<void>> {
	const suffix = randomUUID().slice(0, 8);
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `requestable-${suffix}` })
		.returning({ id: documentCategory.id });
	const [doc] = await db
		.insert(document)
		.values({
			slug: `requestable-${suffix}`,
			categoryId: category!.id,
			tier: 'request',
			status: 'published'
		})
		.returning({ id: document.id });

	return async () => {
		await db.delete(document).where(eq(document.id, doc!.id));
		await db.delete(documentCategory).where(eq(documentCategory.id, category!.id));
	};
}
