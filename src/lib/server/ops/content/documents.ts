import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '../sentences';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { DOCUMENT_STATUSES, DOCUMENT_TIERS } from '../../../content-types';
import { translationAction } from '../../admin/actions';
import { documentGroupIds, setDocumentGroups } from '../../access/groups';
import { recordEvent } from '../../audit';
import { documentShownIn } from '../../../admin/documents';
import { getConfig } from '../../config';
import {
	addDocumentFile,
	createDocument,
	deleteDocument,
	lockDocumentForDelete,
	deleteDocumentFile,
	getDocumentForAdmin,
	HOME_DOCUMENTS,
	listDocumentsForAdmin,
	reorderDocuments,
	setDocumentPins,
	setDocumentTranslation,
	updateDocument
} from '../../content/documents';
import type { Db } from '../../db';
import {
	accessGroup,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentFile,
	documentTranslation
} from '../../db/schema';
import { slugField } from '../../slug';
import { getStorage, newStorageKey } from '../../storage';
import { pdfInflatedMax } from '../../pdf/inflation';
import { baseName, checkUploadBytes, readPdfPageCount, UploadRejected } from '../../upload';
import { actorColumns, actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	NOT_REMOVABLE,
	auditName,
	changesOf,
	createSlug,
	expectedUpdatedAt,
	idListField,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	optionalDate,
	orderListField,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	requireEvery,
	reviewedChange,
	reviewedText,
	sameMembers,
	sameOrder,
	sameSet,
	textField,
	translationsInput,
	withIsoUpdatedAt,
	listed,
	tierChange
} from './shared';

/**
 * The documents editor's actions as operations (operations spec §Operations),
 * one to one with `admin/documents/*`, so their audit events are the
 * console's events. A file travels as base64 in `documents.upload_file`, which
 * is the one upload path: the console's multipart action encodes what it read
 * and calls it. Every content section is open to approvers, so every
 * operation here needs `approver`.
 */

const documentAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	categoryId: z.string(),
	tier: z.enum(DOCUMENT_TIERS),
	status: z.enum(DOCUMENT_STATUSES),
	position: z.number(),
	/** The place on the home page, from 0, or null when it is not pinned (`documents.pin`). */
	pinPosition: z.number().nullable(),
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
	pinPosition: true,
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

/** A document's title per locale: the name a person reads it by. */
const titlesOf = (db: Db, id: string) =>
	namesOf(db, documentTranslation.documentId, documentTranslation.title, id);

const TRANSLATED = {
	table: document,
	owner: documentTranslation.documentId,
	required: ['title'],
	optional: ['summary']
} as const;

/** What `documents.update` names when it waits under review; the tier has its own rule. */
const REVIEWED = {
	slug: m.pending_field_slug,
	categoryId: m.pending_field_category,
	groupIds: m.pending_field_access_groups
} as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setDocumentTranslation(db, id, locale, {
			title: entry.title!,
			summary: entry.summary ?? null
		});
	}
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
	title: 'List documents',
	summary: 'List every document, published or not, with its titles.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(documentRow),
	run: async (ctx) => (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt)
});

export const getDocument = defineOperation({
	name: 'documents.get',
	title: 'Get document',
	summary:
		'Read one document with its translations, access groups and files (no storage keys), including the updatedAt an update must send back.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: documentAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createDocumentOp = defineOperation({
	name: 'documents.create',
	title: 'Create document',
	summary:
		'Create a draft document in a category and tier, with its title (and summary) per locale. Without a slug, one is made from the title in the default locale.',
	role: 'approver',
	scope: 'content:write',
	// A new document is a draft, which no visitor sees, so creating one needs
	// nobody's confirmation.
	agent: 'allowed',
	uniqueField: 'slug',
	foreignKeyFields: { document_category_id_document_category_id_fk: 'categoryId' },
	input: z.object({
		slug: slugField.optional(),
		categoryId: z.string().uuid(),
		tier: z.enum(DOCUMENT_TIERS),
		translations: translationsInput.optional()
	}),
	output: documentAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const titles = namesFromInput(values, 'title');
		const name = auditName(titles);
		const slug = await createSlug(ctx.db, document.slug, input.slug, name);
		const id = await createDocument(ctx.db, {
			slug,
			categoryId: input.categoryId,
			tier: input.tier
		});
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'document.created',
			...audited(ctx, id),
			meta: { slug, name, tier: input.tier }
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
	groupIds: idListField
});

export const updateDocumentOp = defineOperation({
	name: 'documents.update',
	title: 'Update document',
	summary:
		"Change a document's slug, category, tier and access groups (the full list; one left out is removed). A document moved to another category goes last in it; the order within a category is documents.reorder's, and the home page's documents are documents.pin's. Status is documents.set_status. On a published document, changing the tier, or the access groups of one that is not public, waits for your person to confirm it and must change nothing else. When an admin has put documents under review, any change to a published one waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		document_category_id_document_category_id_fk: 'categoryId',
		document_group_group_id_access_group_id_fk: 'groupIds'
	},
	input: updateInput,
	output: documentAdmin,
	// On a published document, the tier and the access groups decide who may
	// read it and on what terms: `nda` to `request` drops the agreement, a
	// group carries an NDA template. Each is the person's to confirm. A draft
	// is edited freely, and a public document's groups gate nothing.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				categoryId: document.categoryId,
				tier: document.tier,
				status: document.status,
				updatedAt: document.updatedAt
			})
			.from(document)
			.where(eq(document.id, input.id));
		if (row?.status !== 'published') return null;
		// The groups asked for by slug, so the person reads what they confirm.
		const asked =
			input.groupIds.length === 0
				? []
				: await ctx.db
						.select({ slug: accessGroup.slug })
						.from(accessGroup)
						.where(inArray(accessGroup.id, input.groupIds));
		return {
			slug: row.slug,
			label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug),
			categoryId: row.categoryId,
			tier: row.tier,
			updatedAt: row.updatedAt,
			groupIds: await documentGroupIds(ctx.db, input.id),
			askedGroupSlugs: asked.map((group) => group.slug).sort()
		};
	},
	agent: (input, current) => {
		if (!current) return 'allowed';
		const tierChanges = input.tier !== current.tier;
		const groupsChange = current.tier !== 'public' && !sameSet(input.groupIds, current.groupIds);
		if (!tierChanges && !groupsChange) return 'allowed';
		// What the person confirms must be exactly what the description says,
		// so the confirmed change travels alone (see publishOnly).
		const field = tierChanges ? 'tier' : 'groupIds';
		const unchanged =
			input.slug === current.slug &&
			input.categoryId === current.categoryId &&
			(tierChanges ? sameSet(input.groupIds, current.groupIds) : true);
		if (!unchanged) {
			throw new OpError('invalid', {
				field,
				detail:
					'a change of tier or access groups on a published document must change nothing else; save the other changes first, then ask for this one alone'
			});
		}
		return 'confirm';
	},
	// `current` is null for a document that is not published.
	review: {
		type: 'documents',
		when: (input, current) => !!current && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		const item = m.pending_item_document_published({ label }, { locale });
		if (current && input.tier !== current.tier) {
			return tierChange(item, current.tier, input.tier, locale);
		}
		if (current && (current.tier === 'public' || sameSet(input.groupIds, current.groupIds))) {
			return reviewedChange(
				item,
				changesOf(input, current, REVIEWED, ['categoryId', 'groupIds'], locale),
				locale
			);
		}
		const groups = current?.askedGroupSlugs.join(', ') || m.pending_none({}, { locale });
		return m.pending_document_groups({ item, groups }, { locale });
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		const { slug, categoryId, tier, groupIds } = input;
		await updateDocument(ctx.db, input.id, { slug, categoryId, tier });
		await setDocumentGroups(ctx.db, input.id, groupIds);
		// Always `document.updated`: publication is `set_status`'s business, and
		// deriving it here as well would emit `document.published` on a slug edit.
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: 'document.updated',
			...audited(ctx, input.id),
			meta: {
				slug,
				name: auditName(shape.titles),
				categoryId,
				tier,
				groupIds,
				...ctx.confirmation
			}
		});
		return shape;
	}
});

export const setDocumentTranslations = defineOperation({
	name: 'documents.set_translations',
	title: 'Set document translations',
	summary: `Write a document's title (required) and summary (optional) per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put documents under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: documentAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: document.slug, status: document.status, updatedAt: document.updatedAt })
			.from(document)
			.where(eq(document.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	review: { type: 'documents', when: (_input, current) => current?.status === 'published' },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_document_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updateDocument(ctx.db, input.id, {});
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('document'),
			...audited(ctx, input.id),
			meta: { name: auditName(shape.titles), locales: [...values.keys()] }
		});
		return shape;
	}
});

export const setDocumentStatus = defineOperation({
	name: 'documents.set_status',
	title: 'Set document status',
	summary:
		'Publish a document, archive it, or return it to draft. It waits for your person to confirm it, unless the document already has that status, which changes nothing.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				tier: document.tier,
				status: document.status,
				updatedAt: document.updatedAt
			})
			.from(document)
			.where(eq(document.id, input.id))
			// Locked, as an upload's is: "nothing changes" must still hold when
			// `run` reads the status, or a change would run unconfirmed.
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await titlesOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	// Publication is the person's decision whichever way it goes: a document
	// taken down also cuts off every grant holder reading it. The status it
	// already has changes nothing, so there is nothing to confirm.
	agent: (input, current) => (current?.status === input.status ? 'allowed' : 'confirm'),
	describe: (input, current, locale) => {
		const item = m.pending_item_document({ label: current?.label ?? input.id }, { locale });
		// Publishing a public-tier document opens it to every visitor, which the
		// person must be able to tell from the wording alone.
		return input.status === 'published'
			? current?.tier === 'public'
				? m.pending_publish_everyone({ item }, { locale })
				: m.pending_publish({ item }, { locale })
			: input.status === 'archived'
				? m.pending_document_archive({ item }, { locale })
				: m.pending_document_draft({ item }, { locale });
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		status: z.enum(DOCUMENT_STATUSES)
	}),
	output: documentAdmin,
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		const [row] = await ctx.db
			.select({ status: document.status })
			.from(document)
			.where(eq(document.id, input.id));
		// The status it already has: nothing is written, and above all no event.
		// The log is append-only, so "returned to draft" for a document that
		// never left it would be a wrong row for good.
		if (row!.status === input.status) return adminShape(ctx.db, input.id);
		await updateDocument(ctx.db, input.id, { status: input.status });
		// Publication, archival and the return to draft get their own audit
		// actions rather than hiding inside document.updated: they are the events
		// an auditor asks about.
		await recordEvent(ctx.db, {
			action:
				input.status === 'published'
					? 'document.published'
					: input.status === 'archived'
						? 'document.archived'
						: 'document.unpublished',
			...audited(ctx, input.id),
			meta: {
				status: input.status,
				...ctx.confirmation
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteDocumentOp = defineOperation({
	name: 'documents.delete',
	title: 'Delete document',
	summary:
		'Delete a draft or archived document, its translations and every stored file. A published document is refused: unpublish it first.',
	role: 'approver',
	scope: 'content:write',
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
		// file and leaves the audit trail with nothing left to name. The rows the
		// delete sets to null are locked first, in the order their own writers
		// take them (`lockDocumentForDelete`).
		const status = await lockDocumentForDelete(ctx.db, input.id);
		if (!status) throw new OpError('not_found');
		if (status === 'published') {
			throw new OpError('precondition', { detail: 'unpublish first' });
		}

		ctx.discard(
			await deleteDocument(ctx.db, {
				id: input.id,
				actor: actorToAudit(ctx.actor),
				ip: ctx.ip,
				ua: ctx.ua,
				// Read before the row goes: the event names what was deleted, as it read.
				name: auditName(await titlesOf(ctx.db, input.id))
			})
		);
		return { deleted: true as const };
	}
});

const uploadInput = z.object({
	documentId: z.string().uuid(),
	// Checked here rather than in `run`: the pending action's description quotes
	// it, and a description is read by a person before anything has run.
	locale: z
		.string()
		.refine((value) => getConfig().locales.includes(value), 'not an enabled locale'),
	filename: textField(255).min(1),
	contentBase64: z.base64(),
	validFrom: optionalDate,
	validUntil: optionalDate,
	// The server sets it on an upload that waits (`pinUpdatedAt`); an agent may send it
	// too, and it must match the document's current version or the call is a conflict.
	expectedUpdatedAt: expectedUpdatedAt.optional()
});

type CheckedUpload = {
	filename: string;
	contentType: string;
	bytes: Uint8Array;
	pageCount: number;
};

/**
 * The verdicts on uploads in flight, by their parsed input. An agent's upload
 * is judged before its mode is decided, because a pending action stores its
 * input: unjudged, any bytes sent to a published document would be kept. `run`
 * needs the same verdict, and is handed the same input object, so the file is
 * decoded and parsed once per call. A confirmed upload is parsed from the
 * stored input, a new object, and is judged again under the limits of the day.
 */
const checkedUploads = new WeakMap<object, Promise<CheckedUpload>>();

function checkedUpload(input: z.infer<typeof uploadInput>): Promise<CheckedUpload> {
	let checked = checkedUploads.get(input);
	if (!checked) {
		checked = checkUpload(input);
		checkedUploads.set(input, checked);
	}
	return checked;
}

async function checkUpload(input: z.infer<typeof uploadInput>): Promise<CheckedUpload> {
	const config = getConfig();
	const bytes = new Uint8Array(Buffer.from(input.contentBase64, 'base64'));
	const file = { filename: baseName(input.filename), contentType: 'application/pdf', bytes };
	try {
		checkUploadBytes(file, {
			maxBytes: config.maxUploadBytes,
			allowedTypes: ['application/pdf']
		});
		// Bytes are not what watermarking costs, pages are (readPdfPageCount):
		// refused before storage, and the count it read is kept on the file.
		const pageCount = await readPdfPageCount(
			bytes,
			config.maxPdfPages,
			pdfInflatedMax(config.maxUploadBytes)
		);
		return { ...file, pageCount };
	} catch (cause) {
		if (cause instanceof UploadRejected) {
			throw new OpError('invalid', { field: 'contentBase64', detail: cause.message });
		}
		throw cause;
	}
}

export const uploadDocumentFile = defineOperation({
	name: 'documents.upload_file',
	title: 'Upload document file',
	summary:
		"Upload a PDF as a document's next version in one locale, which becomes its current file. Send the bytes as base64 in contentBase64; the filename is display only. validFrom and validUntil are optional dates. On a published document it waits for your person to confirm it: visitors download the current file. It changes the document's updatedAt, so read the document again before you update it.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	// A new version of a published document is what its readers download from
	// then on, so an agent's waits for its person, as deleting one does. A
	// draft's or an archived one's is uploaded freely.
	current: async (ctx, input) => {
		// Before the row is locked: reading a PDF is the slow part.
		await checkedUpload(input);
		const [row] = await ctx.db
			.select({ slug: document.slug, status: document.status, updatedAt: document.updatedAt })
			.from(document)
			.where(eq(document.id, input.documentId))
			// Locked, as a delete's is: a publish must not slip in between the
			// decision and the upload. Held through the storage write, which only
			// an agent's call pays; the console decides no mode.
			.for('update');
		if (!row) return null;
		return {
			...row,
			label: named(await titlesOf(ctx.db, input.documentId), ctx.locale, row.slug)
		};
	},
	agent: (_input, current) => (current?.status === 'published' ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_document_upload(
			{
				filename: baseName(input.filename),
				locale: input.locale,
				item: m.pending_item_document_published(
					{ label: current?.label ?? input.documentId },
					{ locale }
				)
			},
			{ locale }
		),
	// The name the description quotes is read with this version (see
	// controls.delete).
	pin: pinUpdatedAt,
	input: uploadInput,
	output: z.object({
		fileId: z.string(),
		version: z.number(),
		sizeBytes: z.number(),
		pageCount: z.number()
	}),
	run: async (ctx, input) => {
		const [owner] = await ctx.db
			.select({ id: document.id })
			.from(document)
			.where(eq(document.id, input.documentId));
		// Before anything is stored, and without a lock: a document that is not
		// there must not leave an object behind for nothing to name.
		if (!owner) throw new OpError('not_found');

		const { pageCount, ...file } = await checkedUpload(input);

		const storage = getStorage();
		const stored = await storage.put(newStorageKey(), file.bytes);
		try {
			// Locked only now, so a slow write to storage never holds the row. A
			// document deleted since the check above is `not_found` all the same.
			if (input.expectedUpdatedAt) {
				await lockCurrent(ctx.db, document, input.documentId, input.expectedUpdatedAt);
			} else {
				const [locked] = await ctx.db
					.select({ id: document.id })
					.from(document)
					.where(eq(document.id, input.documentId))
					.for('update');
				if (!locked) throw new OpError('not_found');
			}
			const uploader = actorColumns(ctx.actor);
			const fileId = await addDocumentFile(ctx.db, {
				documentId: input.documentId,
				locale: input.locale,
				storageKey: stored.key,
				sha256: stored.sha256,
				sizeBytes: stored.size,
				filename: file.filename,
				contentType: file.contentType,
				pageCount,
				validFrom: input.validFrom ? new Date(input.validFrom) : null,
				validUntil: input.validUntil ? new Date(input.validUntil) : null,
				uploadedByStaffId: uploader.staffId,
				uploadedByServicePrincipalId: uploader.servicePrincipalId
			});
			await recordEvent(ctx.db, {
				action: 'document_file.uploaded',
				actor: actorToAudit(ctx.actor),
				subjectType: 'document_file',
				subjectId: fileId,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: {
					documentId: input.documentId,
					locale: input.locale,
					sha256: stored.sha256,
					filename: file.filename,
					...ctx.confirmation
				}
			});
			const [row] = await ctx.db
				.select({ version: documentFile.version })
				.from(documentFile)
				.where(eq(documentFile.id, fileId));
			return { fileId, version: row!.version, sizeBytes: stored.size, pageCount };
		} catch (cause) {
			// The row and its event roll back with the transaction; the object
			// is outside it, and would otherwise sit in storage with nothing
			// naming it. A failure at COMMIT, after this returns, or of a
			// confirmation around this operation, leaves it unnamed all the
			// same: the storage sweep collects it once it is a day old.
			await storage.delete(stored.key).catch(() => {});
			throw cause;
		}
	}
});

export const deleteDocumentFileOp = defineOperation({
	name: 'documents.delete_file',
	title: 'Delete document file',
	summary:
		"Delete one stored file of a document. On a published document it waits for your person to confirm it: visitors may be reading that file. It changes the document's updatedAt, so read the document again before you update it.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				status: document.status,
				updatedAt: document.updatedAt,
				locale: documentFile.locale,
				version: documentFile.version,
				isCurrent: documentFile.isCurrent
			})
			.from(document)
			.leftJoin(
				documentFile,
				and(eq(documentFile.documentId, document.id), eq(documentFile.id, input.fileId))
			)
			.where(eq(document.id, input.documentId))
			// The document only: the file side of an outer join cannot be locked,
			// and the document's status is what the mode is decided from.
			.for('update', { of: document });
		if (!row) return null;
		return {
			...row,
			label: named(await titlesOf(ctx.db, input.documentId), ctx.locale, row.slug)
		};
	},
	// Only a published document's files are in front of visitors; a draft's or
	// an archived one's are edited freely.
	agent: (_input, current) => (current?.status === 'published' ? 'confirm' : 'allowed'),
	// Names the file, so the person confirming sees which of the document's
	// versions goes, not only that one does.
	describe: (input, current, locale) => {
		const item = m.pending_item_document_published(
			{ label: current?.label ?? input.documentId },
			{ locale }
		);
		if (!current?.locale) return m.pending_document_delete_file_unknown({ item }, { locale });
		return (
			current.isCurrent ? m.pending_document_delete_file_current : m.pending_document_delete_file
		)({ item, locale: current.locale, version: current.version! }, { locale });
	},
	// The document's version, not a file's: a file has none, and the name the
	// description names is the document's (see controls.delete).
	pin: pinUpdatedAt,
	input: z.object({
		documentId: z.string().uuid(),
		fileId: z.string().uuid(),
		expectedUpdatedAt: expectedUpdatedAt.optional()
	}),
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, document, input.documentId, input.expectedUpdatedAt);
		}
		const key = await deleteDocumentFile(ctx.db, {
			fileId: input.fileId,
			documentId: input.documentId,
			actor: actorToAudit(ctx.actor),
			ip: ctx.ip,
			ua: ctx.ua,
			confirmation: ctx.confirmation
		});
		if (key === null) throw new OpError('not_found');
		ctx.discard([key]);
		return { deleted: true as const };
	}
});

const EVERY_DOCUMENT = 'ids must name every document of the category, each once';

/**
 * Locks the category's documents in id order, then the category's row, and
 * reads the documents in the order the console and the documents page show
 * (position, then slug), or null when the category does not exist.
 *
 * The documents come first, in the order `documents.pin` takes every
 * document. Taken after the category, a three-way cycle closes: a
 * `documents.update` moving a document into this category holds that
 * document and waits on the category's key-share lock, which a reorder
 * holding the category blocks; the reorder waits on a document the pin
 * holds; the pin waits on the moved document. Taken first, a reorder holds no
 * category while it waits on a document.
 *
 * Holding the category's row then serialises two reorders of one category,
 * and a document created in it or moved into it, which checks its foreign
 * key under a share lock: such a write commits first, and the order read
 * after it names the new document, so a list that does not is refused as a
 * precondition rather than written past it.
 */
async function lockedCategory(db: Db, categoryId: string) {
	const locked = await db
		.select({ id: document.id })
		.from(document)
		.where(eq(document.categoryId, categoryId))
		.orderBy(asc(document.id))
		.for('update');
	const [category] = await db
		.select({ slug: documentCategory.slug })
		.from(documentCategory)
		.where(eq(documentCategory.id, categoryId))
		.for('update');
	if (!category) return null;
	const rows = await db
		.select({ id: document.id, slug: document.slug, status: document.status })
		.from(document)
		.where(eq(document.categoryId, categoryId))
		.orderBy(asc(document.position), asc(document.slug));
	// A document that arrived between the two locks is one this call holds no
	// lock on, and writing its position would wait on a document while holding
	// the category. Whoever moved it in committed first, so the list the caller
	// sent was read before it: refused as stale, as any list missing one is.
	const held = new Set(locked.map((row) => row.id));
	if (rows.some((row) => !held.has(row.id))) {
		throw new OpError('precondition', { field: 'ids', detail: EVERY_DOCUMENT });
	}
	return { slug: category.slug, rows };
}

const categoryNames = (db: Db, categoryId: string) =>
	namesOf(db, documentCategoryTranslation.categoryId, documentCategoryTranslation.name, categoryId);

/** Each document as a pending action's sentence names it, in one read. */
async function titled(db: Db, rows: readonly { id: string; slug: string }[], locale: string) {
	const ids = rows.map((row) => row.id);
	const titles =
		ids.length === 0
			? []
			: await db
					.select({
						id: documentTranslation.documentId,
						locale: documentTranslation.locale,
						title: documentTranslation.title
					})
					.from(documentTranslation)
					.where(inArray(documentTranslation.documentId, ids));
	return new Map(
		rows.map((row) => [
			row.id,
			named(
				Object.fromEntries(
					titles.filter((title) => title.id === row.id).map((t) => [t.locale, t.title])
				),
				locale,
				row.slug
			)
		])
	);
}

export const reorderDocumentsOp = defineOperation({
	name: 'documents.reorder',
	title: 'Reorder documents',
	summary:
		"Set the order of a category's documents on the documents page: ids is every document of the category, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. The home page's documents and their order are documents.pin's. When an admin has put documents under review, an order that moves a published document waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	// Order changes no document's text, tier or visibility, so it is the
	// agent's to set; only under review does moving a published one wait.
	agent: 'allowed',
	input: z.object({
		categoryId: z.string().uuid(),
		ids: orderListField,
		// The order the caller last read, as `expectedUpdatedAt` is a row's
		// version. The console posts the order its list loaded, and a pending
		// reorder carries the one it was described from; optional for a caller
		// that means to set the order whatever it now is.
		expectedOrder: orderListField.optional()
	}),
	output: z.array(documentRow),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx, input) => {
		const category = await lockedCategory(ctx.db, input.categoryId);
		if (!category) return null;
		const { rows } = category;
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.status === 'published').map((row) => row.id)),
			label: named(await categoryNames(ctx.db, input.categoryId), ctx.locale, category.slug),
			labels: await titled(ctx.db, rows, ctx.locale)
		};
	},
	// A list that does not name the category's documents is refused by `pin`,
	// not queued for a person to confirm something that cannot apply.
	review: {
		type: 'documents',
		when: (input, current) =>
			!!current &&
			sameMembers(input.ids, current.order) &&
			input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id)
	},
	// `pin` has refused any id the category does not hold, so every one has a name.
	describe: (input, current, locale) =>
		m.pending_reorder_documents(
			{
				label: current?.label ?? m.pending_unknown({}, { locale }),
				list: listed(input.ids, current?.labels, locale)
			},
			{ locale }
		),
	// A waiting reorder is pinned to the order it was described from, so
	// confirming it after somebody reordered the category fails rather than
	// undoing their order. An order the agent sent must be that one: a stale
	// one is a conflict at once, not a request that fails later (as
	// `pinUpdatedAt`).
	pin: (input, current) => {
		if (!current) return input;
		if (input.expectedOrder && !sameOrder(input.expectedOrder, current.order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, current.order, 'ids', EVERY_DOCUMENT);
		return { ...input, expectedOrder: current.order };
	},
	run: async (ctx, input) => {
		const category = await lockedCategory(ctx.db, input.categoryId);
		if (!category) throw new OpError('not_found');
		const order = category.rows.map((row) => row.id);
		if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, order, 'ids', EVERY_DOCUMENT);
		// The order that stands: nothing is written, and above all no event.
		if (!sameOrder(input.ids, order)) {
			await reorderDocuments(ctx.db, input.categoryId, input.ids);
			await recordEvent(ctx.db, {
				action: 'document.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'document_category',
				subjectId: input.categoryId,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: {
					name: auditName(await categoryNames(ctx.db, input.categoryId)),
					ids: input.ids,
					...ctx.confirmation
				}
			});
		}
		return (await listDocumentsForAdmin(ctx.db))
			.filter((row) => row.categoryId === input.categoryId)
			.map(withIsoUpdatedAt);
	}
});

/**
 * Every document, locked in id order, which no write changes, and the pinned
 * ones in pin order.
 *
 * Pins have no parent row whose lock could stand for the list, and two calls
 * that each pin a different document into an empty home page lock no row in
 * common unless every row is taken. `lockedCategory` takes a category's
 * documents in the same order, before its category row, and every other
 * document writer holds its own row only: `documents.update` holds one, then
 * at most a key-share lock on a category, which nothing that waits on a
 * document holds. So nothing closes a cycle with this. `no key update`, because a pin changes no
 * key: a posture statement or certification linking a document checks it
 * under a key-share lock, which this leaves free, and a document's delete,
 * which locks those links first (`lockDocumentForDelete`) and the document last,
 * waits here without holding anything this waits for.
 */
async function lockedPins(db: Db) {
	const rows = await db
		.select({
			id: document.id,
			slug: document.slug,
			status: document.status,
			categoryId: document.categoryId,
			pinPosition: document.pinPosition
		})
		.from(document)
		.orderBy(asc(document.id))
		.for('no key update');
	const pinned = rows
		.filter((row) => row.pinPosition !== null)
		.sort((a, b) => a.pinPosition! - b.pinPosition!);
	return { rows, pinned: pinned.map((row) => row.id) };
}

const EVERY_PIN = 'pinned must name documents that exist, each once';

/** Why a visitor does not see a pinned document, said after its name. */
type NotShown = (inputs: { name: string }, options: { locale: Locale }) => string;

/**
 * Why each of these documents would take no place on the home page, by the
 * rule the console's list says it with (`documentShownIn`): not published,
 * or published with no title or category name any enabled language can read.
 */
async function notShown(
	db: Db,
	rows: readonly { id: string; status: string; categoryId: string }[]
): Promise<Map<string, NotShown>> {
	const ids = rows.map((row) => row.id);
	const categoryIds = [...new Set(rows.map((row) => row.categoryId))];
	const [titles, names] = await Promise.all([
		ids.length === 0
			? []
			: db
					.select({ id: documentTranslation.documentId, locale: documentTranslation.locale })
					.from(documentTranslation)
					.where(inArray(documentTranslation.documentId, ids)),
		categoryIds.length === 0
			? []
			: db
					.select({
						id: documentCategoryTranslation.categoryId,
						locale: documentCategoryTranslation.locale
					})
					.from(documentCategoryTranslation)
					.where(inArray(documentCategoryTranslation.categoryId, categoryIds))
	]);
	const { locales, defaultLocale } = getConfig();
	const reasons = new Map<string, NotShown>();
	for (const row of rows) {
		if (row.status !== 'published') {
			reasons.set(row.id, m.pending_pin_not_published);
			continue;
		}
		const shownIn = documentShownIn(
			titles.filter((title) => title.id === row.id).map((title) => title.locale),
			names.filter((name) => name.id === row.categoryId).map((name) => name.locale),
			locales,
			defaultLocale
		);
		if (shownIn.length === 0) reasons.set(row.id, m.pending_pin_unreadable);
	}
	return reasons;
}

/**
 * Refuses a pin list naming a document that does not exist, or one twice.
 * Run by `pin` as well as `run`, as `requireEvery` is for a reorder: a list
 * that can never apply is refused when the agent sends it, never queued.
 */
function requireDocuments(ids: readonly string[], known: readonly { id: string }[]) {
	const all = new Set(known.map((row) => row.id));
	if (new Set(ids).size !== ids.length || ids.some((id) => !all.has(id))) {
		throw new OpError('precondition', { field: 'pinned', detail: EVERY_PIN });
	}
}

const pinnedList = z.array(z.string().uuid()).max(HOME_DOCUMENTS);

export const pinDocumentsOp = defineOperation({
	name: 'documents.pin',
	title: 'Pin documents to the home page',
	summary: `Decide which documents the portal's home page shows, and in which order: pinned is every pinned document, in home-page order, at most ${HOME_DOCUMENTS}. A document left out is unpinned. Every pin takes one of the ${HOME_DOCUMENTS} places whatever the document's status, but only a published one is shown: a pinned draft or archived document takes its place without showing. expectedOrder, if sent, is the pinned list you last read, and a call made after it changed is a conflict. Any change to the pins or their order waits for your person; sending the list as it stands changes nothing.`,
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: z.object({
		pinned: pinnedList,
		// The pinned list the caller last read, as `expectedUpdatedAt` is a
		// row's version. The console posts the pins its list loaded, and a pending
		// call carries the one it was described from; optional for a caller that
		// means to set the pins whatever they now are.
		expectedOrder: pinnedList.optional()
	}),
	output: z.array(documentRow),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx, input) => {
		const { rows, pinned } = await lockedPins(ctx.db);
		const mentioned = new Set([...pinned, ...input.pinned]);
		const named = rows.filter((row) => mentioned.has(row.id));
		return {
			rows,
			pinned,
			notShown: await notShown(ctx.db, named),
			labels: await titled(ctx.db, named, ctx.locale)
		};
	},
	// What the home page shows and in which order is the person's decision,
	// as publishing is (spec "Documents: an explicit pin"). Only the list as
	// it stands, which changes nothing, is the agent's.
	agent: (input, current) =>
		current && !sameOrder(input.pinned, current.pinned) ? 'confirm' : 'allowed',
	// The whole call in one sentence: the pins as they will read, what that
	// pins and unpins, and which of them a visitor will not see yet. A change
	// that waits is the only change in its call (CLAUDE.md), and this is one
	// change, the pinned list, said whole.
	describe: (input, current, locale) => {
		// `pin` has refused any id the table does not hold, so every one has a name.
		const name = (id: string) => {
			const label = listed([id], current?.labels, locale);
			const why = current?.notShown.get(id);
			return why ? why({ name: label }, { locale }) : label;
		};
		const list = (ids: readonly string[]) => ids.map(name).join(', ');
		const before = new Set(current?.pinned ?? []);
		const after = new Set(input.pinned);
		const pinned = input.pinned.filter((id) => !before.has(id));
		const unpinned = (current?.pinned ?? []).filter((id) => !after.has(id));
		return [
			input.pinned.length > 0
				? m.pending_pin_order({ list: list(input.pinned) }, { locale })
				: m.pending_pin_nothing({}, { locale }),
			pinned.length > 0 ? m.pending_pin_adds({ list: list(pinned) }, { locale }) : null,
			unpinned.length > 0
				? m.pending_pin_removes({ list: listed(unpinned, current?.labels, locale) }, { locale })
				: null
		]
			.filter(Boolean)
			.join('; ');
	},
	// A waiting change is pinned to the list it was described from, so
	// confirming it after somebody changed the pins fails rather than undoing
	// theirs. A list the agent sent must be that one: a stale one is a
	// conflict at once, not a request that fails later.
	pin: (input, current) => {
		if (!current) return input;
		if (input.expectedOrder && !sameOrder(input.expectedOrder, current.pinned)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireDocuments(input.pinned, current.rows);
		return { ...input, expectedOrder: current.pinned };
	},
	run: async (ctx, input) => {
		const { rows, pinned } = await lockedPins(ctx.db);
		if (input.expectedOrder && !sameOrder(input.expectedOrder, pinned)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireDocuments(input.pinned, rows);
		// The list as it stands: nothing is written, and above all no event.
		if (sameOrder(input.pinned, pinned)) {
			return (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt);
		}
		await setDocumentPins(ctx.db, input.pinned);

		// Each document pinned or unpinned gets an event of its own, so its
		// history says so; the list as a whole, order included, is about the
		// home page, with no subject id.
		const before = new Set(pinned);
		const after = new Set(input.pinned);
		const slugs = new Map(rows.map((row) => [row.id, row.slug]));
		for (const id of input.pinned.filter((id) => !before.has(id))) {
			await recordEvent(ctx.db, {
				action: 'document.pinned',
				...audited(ctx, id),
				meta: {
					slug: slugs.get(id),
					name: auditName(await titlesOf(ctx.db, id)),
					...ctx.confirmation
				}
			});
		}
		for (const id of pinned.filter((id) => !after.has(id))) {
			await recordEvent(ctx.db, {
				action: 'document.unpinned',
				...audited(ctx, id),
				meta: {
					slug: slugs.get(id),
					name: auditName(await titlesOf(ctx.db, id)),
					...ctx.confirmation
				}
			});
		}
		await recordEvent(ctx.db, {
			action: 'document.pins_set',
			actor: actorToAudit(ctx.actor),
			subjectType: 'document',
			ip: ctx.ip,
			ua: ctx.ua,
			meta: { pinned: input.pinned, ...ctx.confirmation }
		});
		return (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt);
	}
});

export const DOCUMENT_OPERATIONS = [
	listDocuments,
	getDocument,
	createDocumentOp,
	updateDocumentOp,
	reorderDocumentsOp,
	pinDocumentsOp,
	setDocumentTranslations,
	setDocumentStatus,
	deleteDocumentOp,
	uploadDocumentFile,
	deleteDocumentFileOp
];
