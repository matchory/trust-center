import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DOCUMENT_STATUSES, DOCUMENT_TIERS } from '../../../content-types';
import { translationAction } from '../../admin/actions';
import { documentGroupIds, setDocumentGroups } from '../../access/groups';
import { recordEvent } from '../../audit';
import {
	createDocument,
	deleteDocument,
	getDocumentForAdmin,
	listDocumentsForAdmin,
	setDocumentTranslation,
	updateDocument
} from '../../content/documents';
import type { Db } from '../../db';
import { document } from '../../db/schema';
import { slugField } from '../../slug';
import { getStorage } from '../../storage';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	expectedUpdatedAt,
	lockCurrent,
	publishOnly,
	readTranslationInput,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The documents editor's actions as operations (operations spec §Operations),
 * one to one with `admin/documents/*`, so their audit events are the
 * console's events. Files are not here: an upload is bytes, which no agent
 * sends through a tool call. Every content section is open to approvers, so
 * every operation here needs `approver`.
 */

const documentAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	categoryId: z.string(),
	tier: z.enum(DOCUMENT_TIERS),
	status: z.enum(DOCUMENT_STATUSES),
	position: z.number(),
	titles: z.record(z.string(), z.string()),
	translations: z.array(
		z.object({ locale: z.string(), title: z.string(), summary: z.string().nullable() })
	),
	groupIds: z.array(z.string()),
	// Never the storage key: it is the one thing that locates an object.
	files: z.array(
		z.object({
			id: z.string(),
			locale: z.string(),
			version: z.number(),
			filename: z.string(),
			sizeBytes: z.number(),
			pageCount: z.number().nullable(),
			isCurrent: z.boolean()
		})
	),
	updatedAt: z.string()
});

const documentRow = documentAdmin.pick({
	id: true,
	slug: true,
	categoryId: true,
	tier: true,
	status: true,
	position: true,
	titles: true,
	updatedAt: true
});

const byId = z.object({ id: z.string().uuid() });

async function adminShape(db: Db, id: string) {
	const row = await getDocumentForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return {
		...withIsoUpdatedAt(row),
		groupIds: await documentGroupIds(db, id),
		files: row.files.map((file) => ({
			id: file.id,
			locale: file.locale,
			version: file.version,
			filename: file.filename,
			sizeBytes: file.sizeBytes,
			pageCount: file.pageCount,
			isCurrent: file.isCurrent
		}))
	};
}

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'document',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

export const listDocuments = defineOperation({
	name: 'documents.list',
	summary: 'List every document, published or not, with its titles.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(documentRow),
	run: async (ctx) => (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt)
});

export const getDocument = defineOperation({
	name: 'documents.get',
	summary:
		'Read one document with its translations, access groups and files (no storage keys), including the updatedAt an update must send back.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: documentAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createDocumentOp = defineOperation({
	name: 'documents.create',
	summary:
		'Create a draft document in a category and tier. Give it titles with documents.set_translations.',
	role: 'approver',
	// A new document is a draft, which no visitor sees, so creating one needs
	// nobody's confirmation.
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField,
		categoryId: z.string().uuid(),
		tier: z.enum(DOCUMENT_TIERS)
	}),
	output: documentAdmin,
	run: async (ctx, input) => {
		const id = await createDocument(ctx.db, input);
		await recordEvent(ctx.db, {
			action: 'document.created',
			...audited(ctx, id),
			meta: { slug: input.slug, tier: input.tier }
		});
		return adminShape(ctx.db, id);
	}
});

const updateInput = z.object({
	id: z.string().uuid(),
	expectedUpdatedAt,
	slug: slugField,
	categoryId: z.string().uuid(),
	tier: z.enum(DOCUMENT_TIERS),
	position: z.number().int(),
	groupIds: z.array(z.string().uuid())
});

export const updateDocumentOp = defineOperation({
	name: 'documents.update',
	summary:
		"Change a document's slug, category, tier, position and access groups (the full list; one left out is removed). Status is documents.set_status. Moving a published document into or out of the public tier waits for your person to confirm it, and must change nothing else.",
	role: 'approver',
	uniqueField: 'slug',
	input: updateInput,
	output: documentAdmin,
	// Only a published document's tier is a change of what visitors can read
	// without asking; a draft is edited freely.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				categoryId: document.categoryId,
				tier: document.tier,
				position: document.position,
				status: document.status
			})
			.from(document)
			.where(eq(document.id, input.id));
		if (row?.status !== 'published') return null;
		return {
			slug: row.slug,
			categoryId: row.categoryId,
			tier: row.tier,
			position: row.position,
			groupIds: await documentGroupIds(ctx.db, input.id)
		};
	},
	agent: (input, current) =>
		publishOnly(input, current, {
			published: (row) => row.tier === 'public',
			compare: ['slug', 'categoryId', 'position', 'groupIds'],
			field: 'tier'
		}),
	describe: (input, current) =>
		input.tier === 'public'
			? `Make the published document ${current?.slug ?? input.slug} public`
			: `Take the published document ${current?.slug ?? input.slug} out of the public tier, to ${input.tier}`,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		const { slug, categoryId, tier, position, groupIds } = input;
		await updateDocument(ctx.db, input.id, { slug, categoryId, tier, position });
		await setDocumentGroups(ctx.db, input.id, groupIds);
		// Always `document.updated`: publication is `set_status`'s business, and
		// deriving it here as well would emit `document.published` on a slug edit.
		await recordEvent(ctx.db, {
			action: 'document.updated',
			...audited(ctx, input.id),
			meta: {
				slug,
				categoryId,
				tier,
				position,
				groupIds,
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setDocumentTranslations = defineOperation({
	name: 'documents.set_translations',
	summary:
		"Write a document's title (required) and summary (optional) per locale. A locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: documentAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, {
			required: ['title'],
			optional: ['summary']
		});
		for (const [locale, entry] of values) {
			await setDocumentTranslation(ctx.db, input.id, locale, {
				title: entry.title!,
				summary: entry.summary ?? null
			});
		}
		await updateDocument(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('document'),
			...audited(ctx, input.id),
			meta: { locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setDocumentStatus = defineOperation({
	name: 'documents.set_status',
	summary:
		'Publish a document, archive it, or return it to draft. It always waits for your person to confirm it.',
	role: 'approver',
	// Publication is the person's decision whichever way it goes: a document
	// taken down also cuts off every grant holder reading it.
	agent: 'confirm',
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: document.slug, tier: document.tier })
			.from(document)
			.where(eq(document.id, input.id));
		return row ?? null;
	},
	describe: (input, current) => {
		const slug = current?.slug ?? input.id;
		// Publishing a public-tier document opens it to every visitor, which the
		// person must be able to tell from the wording alone.
		return input.status === 'published'
			? current?.tier === 'public'
				? `Publish the document ${slug} to every visitor`
				: `Publish the document ${slug}`
			: input.status === 'archived'
				? `Archive the document ${slug}`
				: `Return the document ${slug} to draft`;
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		status: z.enum(DOCUMENT_STATUSES)
	}),
	output: documentAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		await updateDocument(ctx.db, input.id, { status: input.status });
		// Publication and archival get their own audit actions rather than
		// hiding inside document.updated: they are the events an auditor asks
		// about. Returning to draft is logged as archived, as the console always
		// has: an action name is permanent once written.
		await recordEvent(ctx.db, {
			action: input.status === 'published' ? 'document.published' : 'document.archived',
			...audited(ctx, input.id),
			meta: {
				status: input.status,
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteDocumentOp = defineOperation({
	name: 'documents.delete',
	summary:
		'Delete a draft or archived document, its translations and every stored file. A published document is refused: unpublish it first.',
	role: 'approver',
	destructive: true,
	// Never needs confirmation: a published document is refused, and what is
	// left is not visible to anyone.
	agent: 'allowed',
	input: byId,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		// The ladder `DOC-TAKEDOWN-IS-DELETE` put on the console, enforced here
		// rather than only in the markup: a published document must be taken
		// down before it can be destroyed, because this deletes every stored
		// file and leaves the audit trail with nothing left to name.
		const [row] = await ctx.db
			.select({ status: document.status })
			.from(document)
			.where(eq(document.id, input.id))
			.for('update');
		if (!row) throw new OpError('not_found');
		if (row.status === 'published') {
			throw new OpError('precondition', { detail: 'unpublish first' });
		}

		await deleteDocument(ctx.db, {
			id: input.id,
			actor: actorToAudit(ctx.actor),
			ip: ctx.ip,
			ua: ctx.ua,
			storage: getStorage()
		});
		return { deleted: true as const };
	}
});

export const DOCUMENT_OPERATIONS = [
	listDocuments,
	getDocument,
	createDocumentOp,
	updateDocumentOp,
	setDocumentTranslations,
	setDocumentStatus,
	deleteDocumentOp
];
