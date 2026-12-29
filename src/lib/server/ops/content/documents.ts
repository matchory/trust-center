import { m } from '#lib/paraglide/messages.js';
import type { Locale, Word } from '../sentences';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { DOCUMENT_STATUSES, DOCUMENT_TIERS, type DocumentTier } from '../../../content-types';
import { documentGroupIds, setDocumentGroups } from '../../access/groups';
import { groupList, groupWords, lockGroupsRead, type GroupWords } from '../access/group-words';
import { recordEvent } from '../../audit';
import { auditName } from '../../audit/naming';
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
	isGated,
	listDocumentsForAdmin,
	reorderDocuments,
	setDocumentPins,
	touchDocument,
	setDocumentTranslation,
	updateDocument
} from '../../content/documents';
import type { Db } from '../../db';
import {
	document,
	documentCategory,
	documentCategoryTranslation,
	documentFile,
	documentTranslation
} from '../../db/schema';
import { slugField } from '../../slug';
import { renderPdfThumbnail } from '../../content/thumbnail';
import { getStorage, newStorageKey, type StorageAdapter } from '../../storage';
import { pdfInflatedMax } from '../../pdf/inflation';
import { baseName, checkPdfUpload, checkUploadBytes, UploadRejected } from '../../upload';
import { actorColumns, actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	notRemovable,
	changedAmong,
	changesOf,
	createSlug,
	expectedUpdatedAt,
	FIRST_TEXT_WAITS,
	isReadable,
	keepsAll,
	orNoText,
	ID_LIST_MAX,
	idListField,
	lockCurrent,
	labelled,
	named,
	namesFromInput,
	namesOf,
	moveSentence,
	movedReaders,
	changesReaders,
	MOVE_ALONE,
	optionalDate,
	orderInput,
	pinOrder,
	movesPublished,
	pinUpdatedAt,
	readTranslationInput,
	quoted,
	requireOrder,
	requireVersions,
	reviewedChange,
	sameOrder,
	sameSet,
	textField,
	translationsInput,
	versionsField,
	versionsOf,
	withIsoUpdatedAt,
	listed,
	tierChange,
	publishInTier,
	reviewInput,
	reviewOutput,
	reviewWords,
	withIsoDates,
	type SettingOf,
	type TranslationValues
} from './shared';
import { documentLabels, documentWords } from './document-words';
import { markReviewedOperation } from './review-mark';
import { deleteTranslationOperation, removalSummary } from './translation-removal';
import { setTranslationsOperation, translated } from './translation-write';

const documentAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	categoryId: z.string(),
	tier: z.enum(DOCUMENT_TIERS),
	status: z.enum(DOCUMENT_STATUSES),
	position: z.number(),
	pinPosition: z.number().nullable(),
	titles: z.record(z.string(), z.string()),
	translations: z.array(
		z.object({ locale: z.string(), title: z.string(), summary: z.string().nullable() })
	),
	groupIds: z.array(z.string()),
	...reviewOutput,
	// Never the storage key.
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
		...withIsoDates(row),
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

const titlesOf = (db: Db, id: string) =>
	namesOf(db, documentTranslation.documentId, documentTranslation.title, id);

const wordsOf = async (db: Db, row: { id: string; slug: string }) =>
	(await documentWords(db, [row])).get(row.id)!;

async function categoryOf(db: Db, id: string) {
	const [row] = await db
		.select({ slug: documentCategory.slug })
		.from(documentCategory)
		.where(eq(documentCategory.id, id));
	const names = await namesOf(
		db,
		documentCategoryTranslation.categoryId,
		documentCategoryTranslation.name,
		id
	);
	return row && { ...row, names };
}

const TRANSLATED = {
	table: document,
	owner: documentTranslation.documentId,
	required: ['title'],
	optional: ['summary']
} as const;

const expectedGroups = versionsField(2 * ID_LIST_MAX);

const updateInput = z.object({
	id: z.string().uuid(),
	expectedUpdatedAt,
	slug: slugField,
	categoryId: z.string().uuid(),
	tier: z.enum(DOCUMENT_TIERS),
	groupIds: idListField,
	...reviewInput,
	expectedGroups
});
type Update = z.infer<typeof updateInput>;

const REVIEWED = {
	slug: m.pending_field_slug,
	categoryId: m.pending_field_category,
	groupIds: m.pending_field_access_groups
} as const;
const DESCRIBED = { ...REVIEWED, ...reviewWords } satisfies Record<
	SettingOf<Update, 'tier' | 'expectedGroups'>,
	Word
>;

async function writeTranslations(db: Db, id: string, values: TranslationValues) {
	for (const [locale, entry] of values) {
		await setDocumentTranslation(db, id, locale, {
			title: entry.title!,
			summary: entry.summary ?? null
		});
	}
}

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
		'Read one document with its translations, document groups and files (no storage keys), including the updatedAt an update must send back.',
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

const distinctGroups = (groups: readonly GroupWords[]) => [
	...new Map(groups.map((group) => [group.id, group])).values()
];

const withGroups = (change: string, groups: readonly GroupWords[], locale: Locale) =>
	m.pending_document_with_groups({ change, groups: groupList(groups, locale) }, { locale });

export const updateDocumentOp = defineOperation({
	name: 'documents.update',
	title: 'Update document',
	summary:
		"Change a document's slug, category, tier, document groups (the full list; one left out is removed; expectedGroups, if sent, is the updatedAt of the groups the change names, which access_groups.get gives an admin, and a call made after one changed is a conflict), owner (the staff member reminded before its file expires and when its review is due, null for nobody) and review interval in days (null for no regular review). A document moved to another category goes last in it; the order within a category is documents.reorder's, and the home page's documents are documents.pin's. Status is documents.set_status. On a published document, changing the tier, or the document groups of one that is not public, waits for your person to confirm it and must change nothing else; so does a move between categories whose names are readable in different languages. When an admin has put documents under review, any change to a published one but its owner and review interval waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		document_category_id_document_category_id_fk: 'categoryId',
		document_group_group_id_access_group_id_fk: 'groupIds',
		document_owner_staff_id_staff_user_id_fk: 'ownerStaffId'
	},
	input: updateInput,
	output: documentAdmin,
	// On a published document, tier and groups decide who may read it and under which agreement.
	current: async (ctx, input) => {
		await lockGroupsRead(ctx.db, input.expectedGroups);
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				categoryId: document.categoryId,
				tier: document.tier,
				status: document.status,
				ownerStaffId: document.ownerStaffId,
				reviewIntervalDays: document.reviewIntervalDays,
				updatedAt: document.updatedAt
			})
			.from(document)
			.where(eq(document.id, input.id));
		if (row?.status !== 'published') return null;
		const groupIds = await documentGroupIds(ctx.db, input.id);
		const askedGroups = await groupWords(ctx.db, input.groupIds);
		if (askedGroups.length < new Set(input.groupIds).size) {
			throw new OpError('invalid', { field: 'groupIds', detail: 'no such document group' });
		}
		const { titles, label } = await wordsOf(ctx.db, { id: input.id, slug: row.slug });
		const target = await categoryOf(ctx.db, input.categoryId);
		return {
			slug: row.slug,
			label,
			target,
			moved: movedReaders(titles, (await categoryOf(ctx.db, row.categoryId))!.names, target?.names),
			categoryId: row.categoryId,
			tier: row.tier,
			status: row.status,
			ownerStaffId: row.ownerStaffId,
			reviewIntervalDays: row.reviewIntervalDays,
			updatedAt: row.updatedAt,
			groupIds,
			groups: await groupWords(ctx.db, groupIds),
			askedGroups
		};
	},
	agent: (input, current) => {
		if (!current) return 'allowed';
		const tierChanges = input.tier !== current.tier;
		const groupsChange = isGated(current) && !sameSet(input.groupIds, current.groupIds);
		const moves = changesReaders(current.moved);
		if (!tierChanges && !groupsChange && !moves) return 'allowed';
		const field = tierChanges ? 'tier' : groupsChange ? 'groupIds' : 'categoryId';
		if (changedAmong(DESCRIBED, input, current).some((key) => key !== field)) {
			throw new OpError('invalid', {
				field,
				detail:
					field === 'categoryId'
						? MOVE_ALONE
						: 'a change of tier or document groups on a published document must change nothing else; save the other changes first, then ask for this one alone'
			});
		}
		return 'confirm';
	},
	review: {
		type: 'documents',
		when: (input, current) => !!current && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label(locale) ?? input.slug;
		const item = m.pending_item_document_published({ label }, { locale });
		if (current && input.tier !== current.tier) {
			const change = tierChange(item, current.tier, input.tier, locale);
			return input.tier === 'public' ? change : withGroups(change, current.groups, locale);
		}
		if (current && changesReaders(current.moved)) {
			const { names, slug } = current.target!;
			return moveSentence(item, named(names, locale, slug), current.moved, locale);
		}
		const from = groupList(current?.groups ?? [], locale);
		const to = groupList(current?.askedGroups ?? [], locale);
		if (current && (current.tier === 'public' || sameSet(input.groupIds, current.groupIds))) {
			const { groupIds: groups, ...others } = DESCRIBED;
			const field = groups({}, { locale });
			return reviewedChange(
				item,
				[
					...changesOf(input, current, others, ['categoryId', 'ownerStaffId'], locale),
					...(sameSet(input.groupIds, current.groupIds)
						? []
						: [m.pending_change_value({ field, from, to }, { locale })])
				],
				locale
			);
		}
		return m.pending_document_groups({ item, from, to }, { locale });
	},
	pin: (input, current) => ({
		...pinUpdatedAt(input, current),
		expectedGroups: versionsOf(
			!current
				? []
				: !sameSet(input.groupIds, current.groupIds)
					? distinctGroups([...current.groups, ...current.askedGroups])
					: input.tier !== current.tier && input.tier !== 'public'
						? current.groups
						: []
		)
	}),
	run: async (ctx, input) => {
		await lockGroupsRead(ctx.db, input.expectedGroups);
		const row = await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		const { slug, categoryId, tier, groupIds, ownerStaffId, reviewIntervalDays } = input;
		const settings = {
			slug,
			categoryId,
			tier,
			ownerStaffId,
			reviewIntervalDays
		} satisfies Record<SettingOf<Update, 'groupIds' | 'expectedGroups'>, unknown>;
		if (keepsAll(settings, row) && sameSet(groupIds, await documentGroupIds(ctx.db, input.id))) {
			return adminShape(ctx.db, input.id);
		}
		await updateDocument(ctx.db, input.id, settings);
		await setDocumentGroups(ctx.db, input.id, groupIds);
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
				ownerStaffId,
				reviewIntervalDays
			}
		});
		return shape;
	}
});

const TEXTS = translated({
	...TRANSLATED,
	role: 'approver',
	action: 'document',
	subjectType: 'document',
	output: documentAdmin,
	published: (_ctx, row) => row.status === 'published',
	label: async (ctx, row) => (await wordsOf(ctx.db, row)).label,
	item: m.pending_item_document_published,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	touch: touchDocument,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const setDocumentTranslations = setTranslationsOperation({
	...TEXTS,
	name: 'documents.set_translations',
	title: 'Set document translations',
	summary: `Write a document's title (required) and summary (optional) per locale. A locale left out is unchanged, and so is an optional text; one sent empty is removed. ${notRemovable('documents')} ${FIRST_TEXT_WAITS} When an admin has put documents under review, a change to a published one waits for your person.`,
	review: 'documents',
	firstText: { shows: (row) => row.status === 'published' },
	write: writeTranslations
});

export const setDocumentStatus = defineOperation({
	name: 'documents.set_status',
	title: 'Set document status',
	summary:
		'Publish a document, archive it, or return it to draft. It waits for your person to confirm it, unless the document already has that status, which changes nothing. expectedGroups, if sent, is the updatedAt of the groups that hold it, which access_groups.get gives an admin, and a call made after one changed is a conflict.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	current: async (ctx, input) => {
		await lockGroupsRead(ctx.db, input.expectedGroups);
		const [row] = await ctx.db
			.select({
				slug: document.slug,
				tier: document.tier,
				status: document.status,
				pinPosition: document.pinPosition,
				updatedAt: document.updatedAt
			})
			.from(document)
			.where(eq(document.id, input.id))
			// Locked, so "nothing changes" still holds when `run` reads the status.
			.for('update');
		if (!row) return null;
		const { titles, label } = await wordsOf(ctx.db, { id: input.id, slug: row.slug });
		return {
			...row,
			readable: isReadable(titles),
			label,
			groups: await groupWords(ctx.db, await documentGroupIds(ctx.db, input.id))
		};
	},
	agent: (input, current) => (current?.status === input.status ? 'allowed' : 'confirm'),
	describe: (input, current, locale) => {
		const item = m.pending_item_document({ label: current?.label(locale) ?? input.id }, { locale });
		if (input.status === 'archived') return m.pending_document_archive({ item }, { locale });
		if (input.status === 'draft') return m.pending_document_draft({ item }, { locale });
		if (!current) return m.pending_publish({ item }, { locale });
		// An agent may have chosen the tier and the groups unconfirmed.
		const publishing = publishInTier(item, current.tier as DocumentTier, locale);
		const change =
			current.tier === 'public' ? publishing : withGroups(publishing, current.groups, locale);
		return orNoText(
			current.pinPosition !== null
				? m.pending_document_publish_pinned({ change }, { locale })
				: change,
			current.readable,
			locale,
			m.pending_document_no_text
		);
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		status: z.enum(DOCUMENT_STATUSES),
		expectedGroups
	}),
	output: documentAdmin,
	pin: (input, current) => ({
		...pinUpdatedAt(input, current),
		expectedGroups: versionsOf(
			current && input.status === 'published' && current.tier !== 'public' ? current.groups : []
		)
	}),
	run: async (ctx, input) => {
		await lockGroupsRead(ctx.db, input.expectedGroups);
		const row = await lockCurrent(ctx.db, document, input.id, input.expectedUpdatedAt);
		if (row.status === input.status) return adminShape(ctx.db, input.id);
		await updateDocument(ctx.db, input.id, { status: input.status });
		await recordEvent(ctx.db, {
			action:
				input.status === 'published'
					? 'document.published'
					: input.status === 'archived'
						? 'document.archived'
						: 'document.unpublished',
			...audited(ctx, input.id),
			meta: {
				status: input.status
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
	agent: 'allowed',
	input: byId,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		// Deleting destroys every stored file, so a published document must be taken down first.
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
				name: auditName(await titlesOf(ctx.db, input.id))
			})
		);
		return { deleted: true as const };
	}
});

const uploadInput = z.object({
	documentId: z.string().uuid(),
	// Checked here, not in `run`: the description quotes it before anything has run.
	locale: z
		.string()
		.refine((value) => getConfig().locales.includes(value), 'not an enabled locale'),
	filename: textField(255).min(1),
	contentBase64: z.base64(),
	validFrom: optionalDate,
	validUntil: optionalDate,
	expectedUpdatedAt: expectedUpdatedAt.optional()
});

type CheckedUpload = {
	filename: string;
	contentType: string;
	bytes: Uint8Array;
	pageCount: number;
	thumbnail: Uint8Array | null;
};

/**
 * Keyed by the parsed input, which `run` receives as the same object, so a file is judged once.
 * Judged before the mode: a pending action stores its input, whatever the bytes are.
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
		const { pages, drawable } = await checkPdfUpload(bytes, {
			maxPages: config.maxPdfPages,
			maxInflatedBytes: pdfInflatedMax(config.maxUploadBytes),
			pdfjs: 'draws'
		});
		return {
			...file,
			pageCount: pages,
			thumbnail: drawable ? await renderPdfThumbnail(bytes) : null
		};
	} catch (cause) {
		if (cause instanceof UploadRejected) {
			throw new OpError('invalid', { field: 'contentBase64', detail: cause.message }, { cause });
		}
		throw cause;
	}
}

/** Null when the store refuses it: the document is worth keeping without its thumbnail. */
async function storeThumbnail(
	storage: StorageAdapter,
	thumbnail: Uint8Array
): Promise<string | null> {
	try {
		return (await storage.put(newStorageKey(), thumbnail)).key;
	} catch (cause) {
		console.error(
			JSON.stringify({
				level: 'warn',
				scope: 'storage',
				message: 'could not store a thumbnail',
				error: cause instanceof Error ? cause.message : String(cause)
			})
		);
		return null;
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
	current: async (ctx, input) => {
		// Before the row is locked: reading and drawing a PDF are slow.
		await checkedUpload(input);
		const [row] = await ctx.db
			.select({ slug: document.slug, status: document.status, updatedAt: document.updatedAt })
			.from(document)
			.where(eq(document.id, input.documentId))
			.for('update');
		if (!row) return null;
		const { label } = await wordsOf(ctx.db, { id: input.documentId, slug: row.slug });
		return { ...row, label };
	},
	agent: (_input, current) => (current?.status === 'published' ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_document_upload(
			{
				filename: quoted(baseName(input.filename), 'file'),
				locale: input.locale,
				item: m.pending_item_document_published(
					{ label: current?.label(locale) ?? input.documentId },
					{ locale }
				)
			},
			{ locale }
		),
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
		// Before anything is stored, or a missing document would leave an orphaned object.
		if (!owner) throw new OpError('not_found');

		const { pageCount, thumbnail, ...file } = await checkedUpload(input);

		const storage = getStorage();
		const stored = await storage.put(newStorageKey(), file.bytes);
		let thumbnailKey: string | null = null;
		try {
			if (thumbnail) thumbnailKey = await storeThumbnail(storage, thumbnail);

			// Locked only now, so a slow storage write never holds the row.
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
				thumbnailKey,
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
					filename: file.filename
				}
			});
			const [row] = await ctx.db
				.select({ version: documentFile.version })
				.from(documentFile)
				.where(eq(documentFile.id, fileId));
			return { fileId, version: row!.version, sizeBytes: stored.size, pageCount };
		} catch (cause) {
			// The objects are outside the transaction and would not roll back.
			await storage.delete(stored.key).catch(() => {});
			if (thumbnailKey) await storage.delete(thumbnailKey).catch(() => {});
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
			// Postgres cannot lock the nullable side of an outer join.
			.for('update', { of: document });
		if (!row) return null;
		const { label } = await wordsOf(ctx.db, { id: input.documentId, slug: row.slug });
		return { ...row, label };
	},
	agent: (_input, current) => (current?.status === 'published' ? 'confirm' : 'allowed'),
	describe: (input, current, locale) => {
		const item = m.pending_item_document_published(
			{ label: current?.label(locale) ?? input.documentId },
			{ locale }
		);
		if (!current?.locale) return m.pending_document_delete_file_unknown({ item }, { locale });
		return (
			current.isCurrent ? m.pending_document_delete_file_current : m.pending_document_delete_file
		)({ item, locale: current.locale, version: current.version! }, { locale });
	},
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
		const keys = await deleteDocumentFile(ctx.db, {
			fileId: input.fileId,
			documentId: input.documentId,
			actor: actorToAudit(ctx.actor),
			ip: ctx.ip,
			ua: ctx.ua
		});
		if (keys === null) throw new OpError('not_found');
		ctx.discard(keys);
		return { deleted: true as const };
	}
});

const EVERY_DOCUMENT = 'ids must name every document of the category, each once';

/**
 * Documents first, in id order, then the category. The other way round, a cycle closes: a move
 * into the category holds a document and waits on the category, this waits on a document
 * `documents.pin` holds, and the pin waits on the moved one. `no key update`, as an access request
 * or a grant refers to several documents in an order of its own.
 */
async function lockedCategory(db: Db, categoryId: string) {
	const locked = await db
		.select({ id: document.id })
		.from(document)
		.where(eq(document.categoryId, categoryId))
		.orderBy(asc(document.id))
		.for('no key update');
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
	// One that arrived between the two locks is not locked: writing its position would wait on a
	// document while holding the category.
	const held = new Set(locked.map((row) => row.id));
	if (rows.some((row) => !held.has(row.id))) {
		throw new OpError('precondition', { field: 'ids', detail: EVERY_DOCUMENT });
	}
	return { slug: category.slug, rows };
}

const categoryNames = (db: Db, categoryId: string) =>
	namesOf(db, documentCategoryTranslation.categoryId, documentCategoryTranslation.name, categoryId);

export const reorderDocumentsOp = defineOperation({
	name: 'documents.reorder',
	title: 'Reorder documents',
	summary:
		"Set the order of a category's documents on the documents page: ids is every document of the category, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. The home page's documents and their order are documents.pin's. When an admin has put documents under review, an order that moves a published document waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	agent: 'allowed',
	input: z.object({ categoryId: z.string().uuid(), ...orderInput }),
	output: z.array(documentRow),
	current: async (ctx, input) => {
		const category = await lockedCategory(ctx.db, input.categoryId);
		if (!category) return null;
		const { rows } = category;
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.status === 'published').map((row) => row.id)),
			label: labelled(await categoryNames(ctx.db, input.categoryId), category.slug),
			labels: await documentLabels(ctx.db, rows)
		};
	},
	review: { type: 'documents', when: movesPublished },
	describe: (input, current, locale) =>
		m.pending_reorder_documents(
			{
				label: current?.label(locale) ?? m.pending_unknown({}, { locale }),
				list: listed(input.ids, current?.labels, locale)
			},
			{ locale }
		),
	pin: pinOrder(EVERY_DOCUMENT),
	run: async (ctx, input) => {
		const category = await lockedCategory(ctx.db, input.categoryId);
		if (!category) throw new OpError('not_found');
		const order = category.rows.map((row) => row.id);
		requireOrder(input, order, EVERY_DOCUMENT);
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
					ids: input.ids
				}
			});
		}
		return (await listDocumentsForAdmin(ctx.db, { categoryId: input.categoryId })).map(
			withIsoUpdatedAt
		);
	}
});

/**
 * Locks every document, in id order: two calls pinning different ones share no other row.
 * `no key update` leaves free the key-share lock of a row that links a document.
 */
async function lockedPins(db: Db) {
	const rows = await db
		.select({
			id: document.id,
			slug: document.slug,
			status: document.status,
			categoryId: document.categoryId,
			pinPosition: document.pinPosition,
			updatedAt: document.updatedAt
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

type NotShown = (inputs: { name: string }, options: { locale: Locale }) => string;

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

const pinnedList = z.array(z.string().uuid()).max(HOME_DOCUMENTS);

const pinInput = z.object({
	pinned: pinnedList,
	expectedOrder: pinnedList.optional(),
	expectedVersions: versionsField(HOME_DOCUMENTS)
});

function requirePins(
	input: z.infer<typeof pinInput>,
	{ rows, pinned }: Awaited<ReturnType<typeof lockedPins>>
) {
	if (input.expectedOrder && !sameOrder(input.expectedOrder, pinned)) {
		throw new OpError('conflict', { field: 'expectedOrder' });
	}
	requireVersions(input.expectedVersions, rows);
	const all = new Set(rows.map((row) => row.id));
	const { pinned: ids } = input;
	if (new Set(ids).size !== ids.length || ids.some((id) => !all.has(id))) {
		throw new OpError('precondition', { field: 'pinned', detail: EVERY_PIN });
	}
}

export const pinDocumentsOp = defineOperation({
	name: 'documents.pin',
	title: 'Pin documents to the home page',
	summary: `Decide which documents the portal's home page shows, and in which order: pinned is every pinned document, in home-page order, at most ${HOME_DOCUMENTS}. A document left out is unpinned. Every pin takes one of the ${HOME_DOCUMENTS} places whatever the document's status, but only a published one is shown: a pinned draft or archived document takes its place without showing. expectedOrder, if sent, is the pinned list you last read, and a call made after it changed is a conflict; expectedVersions, if sent, does the same for the updatedAt you last read of the documents it names. Any change to the pins or their order waits for your person; sending the list as it stands changes nothing.`,
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: pinInput,
	output: z.array(documentRow),
	current: async (ctx, input) => {
		const { rows, pinned } = await lockedPins(ctx.db);
		const mentioned = new Set([...pinned, ...input.pinned]);
		const named = rows.filter((row) => mentioned.has(row.id));
		return {
			rows,
			pinned,
			notShown: await notShown(ctx.db, named),
			labels: await documentLabels(ctx.db, named)
		};
	},
	agent: (input, current) =>
		current && !sameOrder(input.pinned, current.pinned) ? 'confirm' : 'allowed',
	describe: (input, current, locale) => {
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
	pin: (input, current) => {
		if (!current) return input;
		requirePins(input, current);
		const { rows, pinned, notShown } = current;
		// A document pinned and shown already is on the home page whatever is decided here.
		const described = rows.filter(
			(row) => input.pinned.includes(row.id) && (!pinned.includes(row.id) || notShown.has(row.id))
		);
		return { ...input, expectedOrder: pinned, expectedVersions: versionsOf(described) };
	},
	run: async (ctx, input) => {
		const locked = await lockedPins(ctx.db);
		requirePins(input, locked);
		const { rows, pinned } = locked;
		if (sameOrder(input.pinned, pinned)) {
			return (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt);
		}
		await setDocumentPins(ctx.db, pinned, input.pinned);

		const before = new Set(pinned);
		const after = new Set(input.pinned);
		const slugs = new Map(rows.map((row) => [row.id, row.slug]));
		for (const id of input.pinned.filter((id) => !before.has(id))) {
			await recordEvent(ctx.db, {
				action: 'document.pinned',
				...audited(ctx, id),
				meta: {
					slug: slugs.get(id),
					name: auditName(await titlesOf(ctx.db, id))
				}
			});
		}
		for (const id of pinned.filter((id) => !after.has(id))) {
			await recordEvent(ctx.db, {
				action: 'document.unpinned',
				...audited(ctx, id),
				meta: {
					slug: slugs.get(id),
					name: auditName(await titlesOf(ctx.db, id))
				}
			});
		}
		await recordEvent(ctx.db, {
			action: 'document.pins_set',
			actor: actorToAudit(ctx.actor),
			subjectType: 'document',
			ip: ctx.ip,
			ua: ctx.ua,
			meta: { pinned: input.pinned }
		});
		return (await listDocumentsForAdmin(ctx.db)).map(withIsoUpdatedAt);
	}
});

export const deleteDocumentTranslationOp = deleteTranslationOperation({
	...TEXTS,
	name: 'documents.delete_translation',
	title: 'Remove document translation',
	summary: removalSummary("a document's title and summary", 'On a published document it')
});

export const markDocumentReviewed = markReviewedOperation({
	name: 'documents.mark_reviewed',
	noun: 'document',
	table: document,
	subjectType: 'document',
	output: documentAdmin,
	label: async (ctx, row) => (await wordsOf(ctx.db, row)).label,
	item: m.pending_item_document,
	auditName: async (db, id) => auditName(await titlesOf(db, id)),
	mark: updateDocument,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const DOCUMENT_OPERATIONS = [
	markDocumentReviewed,
	listDocuments,
	getDocument,
	createDocumentOp,
	updateDocumentOp,
	reorderDocumentsOp,
	pinDocumentsOp,
	setDocumentTranslations,
	deleteDocumentTranslationOp,
	setDocumentStatus,
	deleteDocumentOp,
	uploadDocumentFile,
	deleteDocumentFileOp
];
