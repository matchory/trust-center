import { m } from '#lib/paraglide/messages.js';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createCertification,
	deleteCertification,
	getCertificationForAdmin,
	listCertificationsForAdmin,
	reorderCertifications,
	setCertificationTranslation,
	touchCertification,
	updateCertification,
	type AdminCertification
} from '../../content/certifications';
import type { Db } from '../../db';
import { certification, certificationTranslation } from '../../db/schema';
import { utcDay } from '../../../format';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	notRemovable,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	movesPublished,
	orderInput,
	pinOrder,
	lockCurrent,
	optionalDate,
	optionalText,
	pinUpdatedAt,
	publishOnly,
	quoted,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	requireOrder,
	sameOrder,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	listed,
	reviewInput,
	reviewOutput,
	reviewWords,
	withIsoDates
} from './shared';
import { markReviewedOperation } from './review-mark';
import { deleteTranslationOperation, removalSummary } from './translation-removal';

const certificationAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	framework: z.string(),
	issuer: z.string().nullable(),
	validFrom: z.string().nullable(),
	validUntil: z.string().nullable(),
	certificateDocumentId: z.string().nullable(),
	...reviewOutput,
	published: z.boolean(),
	position: z.number(),
	translations: z.array(z.object({ locale: z.string(), scope: z.string() })),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

const withDays = (row: AdminCertification) => ({
	...withIsoDates(row),
	validFrom: utcDay(row.validFrom),
	validUntil: utcDay(row.validUntil)
});

async function adminShape(db: Db, id: string) {
	const row = await getCertificationForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withDays(row);
}

async function frameworkOf(db: Db, id: string) {
	const [row] = await db
		.select({ framework: certification.framework })
		.from(certification)
		.where(eq(certification.id, id));
	return row?.framework ?? null;
}

const TRANSLATED = {
	table: certification,
	owner: certificationTranslation.certificationId,
	required: ['scope']
} as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	framework: m.pending_field_framework,
	issuer: m.pending_field_issuer,
	certificateDocumentId: m.pending_field_certificate,
	validFrom: m.pending_field_valid_from,
	validUntil: m.pending_field_valid_until
} as const;
const DESCRIBED = { ...REVIEWED, ...reviewWords } as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setCertificationTranslation(db, id, locale, { scope: entry.scope! });
	}
}

const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'certification',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

export const listCertifications = defineOperation({
	name: 'certifications.list',
	title: 'List certifications',
	summary: 'List every certification, published or not, with its translations.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(certificationAdmin),
	run: async (ctx) => (await listCertificationsForAdmin(ctx.db)).map(withDays)
});

export const getCertification = defineOperation({
	name: 'certifications.get',
	title: 'Get certification',
	summary: 'Read one certification, including the updatedAt an update must send back.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: certificationAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createCertificationOp = defineOperation({
	name: 'certifications.create',
	title: 'Create certification',
	summary:
		'Create an unpublished certification, with its scope per locale. The issuer is optional. Without a slug, one is made from the framework.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField.optional(),
		framework: textField(SHORT_TEXT_MAX).trim().min(1),
		issuer: optionalText(SHORT_TEXT_MAX),
		translations: translationsInput.optional()
	}),
	output: certificationAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const slug = await createSlug(ctx.db, certification.slug, input.slug, input.framework);
		const id = await createCertification(ctx.db, {
			slug,
			framework: input.framework,
			issuer: input.issuer,
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null
		});
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'certification.created',
			...audited(ctx, id),
			meta: { slug, name: input.framework, framework: input.framework }
		});
		return adminShape(ctx.db, id);
	}
});

const toDate = (value: string | null) => (value ? new Date(value) : null);

export const updateCertificationOp = defineOperation({
	name: 'certifications.update',
	title: 'Update certification',
	summary:
		"Change a certification's slug, framework, issuer (null for none), published flag, certificate document, validity dates (YYYY-MM-DD, null for none), owner (the staff member reminded before it expires and when its review is due, null for nobody) and review interval in days (null for no regular review). The order is certifications.reorder's. When an admin has put certifications under review, any change to a published one but its owner and review interval waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		certification_certificate_document_id_document_id_fk: 'certificateDocumentId',
		certification_owner_staff_id_staff_user_id_fk: 'ownerStaffId'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		framework: textField(SHORT_TEXT_MAX).trim().min(1),
		issuer: optionalText(SHORT_TEXT_MAX),
		published: z.boolean(),
		certificateDocumentId: z.string().uuid().nullable(),
		...reviewInput,
		validFrom: optionalDate,
		validUntil: optionalDate
	}),
	output: certificationAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: certification.slug,
				framework: certification.framework,
				issuer: certification.issuer,
				published: certification.published,
				certificateDocumentId: certification.certificateDocumentId,
				ownerStaffId: certification.ownerStaffId,
				reviewIntervalDays: certification.reviewIntervalDays,
				validFrom: certification.validFrom,
				validUntil: certification.validUntil,
				updatedAt: certification.updatedAt
			})
			.from(certification)
			.where(eq(certification.id, input.id));
		return row
			? {
					...row,
					validFrom: utcDay(row.validFrom),
					validUntil: utcDay(row.validUntil),
					label: quoted(row.framework, row.slug)
				}
			: null;
	},
	agent: (input, current) =>
		publishOnly(input, current, {
			published: (row) => row.published,
			compare: [
				'slug',
				'framework',
				'issuer',
				'certificateDocumentId',
				'ownerStaffId',
				'reviewIntervalDays',
				'validFrom',
				'validUntil'
			],
			field: 'published'
		}),
	review: {
		type: 'certifications',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) =>
		current && input.published === current.published
			? reviewedChange(
					m.pending_item_certification_published({ label: current.label }, { locale }),
					changesOf(input, current, DESCRIBED, ['certificateDocumentId', 'ownerStaffId'], locale),
					locale
				)
			: (input.published ? m.pending_publish : m.pending_withdraw)(
					{
						item: m.pending_item_certification({ label: current?.label ?? input.slug }, { locale })
					},
					{ locale }
				),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		const meta = {
			slug: input.slug,
			framework: input.framework,
			issuer: input.issuer,
			published: input.published,
			certificateDocumentId: input.certificateDocumentId,
			ownerStaffId: input.ownerStaffId,
			reviewIntervalDays: input.reviewIntervalDays,
			validFrom: toDate(input.validFrom),
			validUntil: toDate(input.validUntil)
		};
		await updateCertification(ctx.db, input.id, meta);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('certification', meta, (data) => data.published),
			...audited(ctx, input.id),
			meta: {
				...meta,
				name: input.framework,
				...ctx.confirmation
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setCertificationTranslations = defineOperation({
	name: 'certifications.set_translations',
	title: 'Set certification translations',
	summary: `Write a certification's scope (required) per locale. A locale left out is unchanged. ${notRemovable('certifications')} When an admin has put certifications under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: certificationAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: certification.slug,
				framework: certification.framework,
				published: certification.published,
				updatedAt: certification.updatedAt
			})
			.from(certification)
			.where(eq(certification.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: quoted(row.framework, row.slug) };
	},
	review: { type: 'certifications', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_certification_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await touchCertification(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('certification'),
			...audited(ctx, input.id),
			meta: { name: await frameworkOf(ctx.db, input.id), locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteCertificationOp = defineOperation({
	name: 'certifications.delete',
	title: 'Delete certification',
	summary:
		'Delete a certification and its translations. Deleting a published one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: certification.slug,
				framework: certification.framework,
				published: certification.published,
				updatedAt: certification.updatedAt
			})
			.from(certification)
			.where(eq(certification.id, input.id))
			.for('update');
		if (!row) return null;
		return { ...row, label: quoted(row.framework, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{
				item: m.pending_item_certification_published(
					{ label: current?.label ?? input.id },
					{ locale }
				)
			},
			{ locale }
		),
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		}
		const name = await frameworkOf(ctx.db, input.id);
		if (!(await deleteCertification(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'certification.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const EVERY_CERTIFICATION = 'ids must name every certification, each once';

/** Locked in id order, which no write changes: in position order two reorders could deadlock. */
async function lockedOrder(db: Db) {
	await db
		.select({ id: certification.id })
		.from(certification)
		.orderBy(asc(certification.id))
		.for('no key update');
	return db
		.select({
			id: certification.id,
			slug: certification.slug,
			framework: certification.framework,
			published: certification.published
		})
		.from(certification)
		.orderBy(asc(certification.position), asc(certification.slug));
}

export const reorderCertificationsOp = defineOperation({
	name: 'certifications.reorder',
	title: 'Reorder certifications',
	summary:
		'Set the order of the certifications: ids is every certification, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put certifications under review, an order that moves a published certification waits for your person.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	agent: 'allowed',
	input: z.object(orderInput),
	output: z.array(certificationAdmin),
	current: async (ctx) => {
		const rows = await lockedOrder(ctx.db);
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			labels: new Map(rows.map((row) => [row.id, quoted(row.framework, row.slug)]))
		};
	},
	review: { type: 'certifications', when: movesPublished },
	describe: (input, current, locale) =>
		m.pending_reorder_certifications(
			{ list: listed(input.ids, current?.labels, locale) },
			{ locale }
		),
	pin: pinOrder(EVERY_CERTIFICATION),
	run: async (ctx, input) => {
		const order = (await lockedOrder(ctx.db)).map((row) => row.id);
		requireOrder(input, order, EVERY_CERTIFICATION);
		if (!sameOrder(input.ids, order)) {
			await reorderCertifications(ctx.db, input.ids);
			await recordEvent(ctx.db, {
				action: 'certification.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'certification',
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { ids: input.ids, ...ctx.confirmation }
			});
		}
		return (await listCertificationsForAdmin(ctx.db)).map(withDays);
	}
});

export const deleteCertificationTranslationOp = deleteTranslationOperation({
	name: 'certifications.delete_translation',
	title: 'Remove certification translation',
	summary: removalSummary("a certification's scope", 'On a published certification it'),
	role: 'approver',
	table: certification,
	owner: certificationTranslation.certificationId,
	action: 'certification',
	subjectType: 'certification',
	output: certificationAdmin,
	published: (_ctx, row) => row.published,
	label: (_ctx, row) => quoted(row.framework, row.slug),
	item: m.pending_item_certification_published,
	auditName: frameworkOf,
	touch: touchCertification,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const markCertificationReviewed = markReviewedOperation({
	name: 'certifications.mark_reviewed',
	noun: 'certification',
	table: certification,
	subjectType: 'certification',
	output: certificationAdmin,
	label: (_ctx, row) => quoted(row.framework, row.slug),
	item: m.pending_item_certification,
	auditName: frameworkOf,
	mark: updateCertification,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const CERTIFICATION_OPERATIONS = [
	markCertificationReviewed,
	listCertifications,
	getCertification,
	createCertificationOp,
	updateCertificationOp,
	reorderCertificationsOp,
	setCertificationTranslations,
	deleteCertificationTranslationOp,
	deleteCertificationOp
];
