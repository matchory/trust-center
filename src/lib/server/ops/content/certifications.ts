import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createCertification,
	deleteCertification,
	getCertificationForAdmin,
	listCertificationsForAdmin,
	setCertificationTranslation,
	updateCertification
} from '../../content/certifications';
import type { Db } from '../../db';
import { certification } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	optionalDate,
	optionalText,
	pinUpdatedAt,
	positionField,
	publishOnly,
	readTranslationInput,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The certifications editor's actions as operations (operations spec
 * §Operations), one to one with `admin/certifications/*`, so their audit
 * events are the console's events. Every content section is open to
 * approvers, so every operation here needs `approver`.
 */

const certificationAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	framework: z.string(),
	issuer: z.string().nullable(),
	validFrom: z.string().nullable(),
	validUntil: z.string().nullable(),
	certificateDocumentId: z.string().nullable(),
	published: z.boolean(),
	position: z.number(),
	translations: z.array(z.object({ locale: z.string(), scope: z.string() })),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

/** The day an operation speaks of; the columns hold midnight UTC. */
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

async function adminShape(db: Db, id: string) {
	const row = await getCertificationForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return {
		...withIsoUpdatedAt(row),
		validFrom: day(row.validFrom),
		validUntil: day(row.validUntil)
	};
}

/** The audit fields every event of an operation carries besides its meta. */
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
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(certificationAdmin),
	run: async (ctx) =>
		(await listCertificationsForAdmin(ctx.db)).map((row) => ({
			...withIsoUpdatedAt(row),
			validFrom: day(row.validFrom),
			validUntil: day(row.validUntil)
		}))
});

export const getCertification = defineOperation({
	name: 'certifications.get',
	title: 'Get certification',
	summary: 'Read one certification, including the updatedAt an update must send back.',
	role: 'approver',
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
		'Create an unpublished certification. The issuer is optional. Give it a scope with certifications.set_translations.',
	role: 'approver',
	// A new certification is never public (the console's create form has no
	// published flag), so creating one needs nobody's confirmation.
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField,
		framework: textField(SHORT_TEXT_MAX).trim().min(1),
		issuer: optionalText(SHORT_TEXT_MAX)
	}),
	output: certificationAdmin,
	run: async (ctx, input) => {
		const id = await createCertification(ctx.db, {
			...input,
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null
		});
		await recordEvent(ctx.db, {
			action: 'certification.created',
			...audited(ctx, id),
			meta: { slug: input.slug, framework: input.framework }
		});
		return adminShape(ctx.db, id);
	}
});

const toDate = (value: string | null) => (value ? new Date(value) : null);

export const updateCertificationOp = defineOperation({
	name: 'certifications.update',
	title: 'Update certification',
	summary:
		"Change a certification's slug, framework, issuer (null for none), position, published flag, certificate document and validity dates (YYYY-MM-DD, null for none).",
	role: 'approver',
	uniqueField: 'slug',
	foreignKeyFields: {
		certification_certificate_document_id_document_id_fk: 'certificateDocumentId'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		framework: textField(SHORT_TEXT_MAX).trim().min(1),
		issuer: optionalText(SHORT_TEXT_MAX),
		position: positionField,
		published: z.boolean(),
		certificateDocumentId: z.string().uuid().nullable(),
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
				position: certification.position,
				published: certification.published,
				certificateDocumentId: certification.certificateDocumentId,
				validFrom: certification.validFrom,
				validUntil: certification.validUntil,
				updatedAt: certification.updatedAt
			})
			.from(certification)
			.where(eq(certification.id, input.id));
		return row ? { ...row, validFrom: day(row.validFrom), validUntil: day(row.validUntil) } : null;
	},
	agent: (input, current) =>
		publishOnly(input, current, {
			published: (row) => row.published,
			compare: [
				'slug',
				'framework',
				'issuer',
				'position',
				'certificateDocumentId',
				'validFrom',
				'validUntil'
			],
			field: 'published'
		}),
	describe: (input, current) =>
		`${input.published ? 'Publish' : 'Withdraw'} the certification ${current?.slug ?? input.slug}`,
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		const meta = {
			slug: input.slug,
			framework: input.framework,
			issuer: input.issuer,
			position: input.position,
			published: input.published,
			certificateDocumentId: input.certificateDocumentId,
			validFrom: toDate(input.validFrom),
			validUntil: toDate(input.validUntil)
		};
		await updateCertification(ctx.db, input.id, meta);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('certification', meta, (data) => data.published),
			...audited(ctx, input.id),
			meta: { ...meta, ...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia }) }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setCertificationTranslations = defineOperation({
	name: 'certifications.set_translations',
	title: 'Set certification translations',
	summary: "Write a certification's scope (required) per locale. A locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: certificationAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, { required: ['scope'] });
		for (const [locale, entry] of values) {
			await setCertificationTranslation(ctx.db, input.id, locale, { scope: entry.scope! });
		}
		await updateCertification(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('certification'),
			...audited(ctx, input.id),
			meta: { locales: [...values.keys()] }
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
	destructive: true,
	// Deleting a published certification takes it off the portal: a change of
	// what visitors see, which is the person's to confirm, as a withdrawal is.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: certification.slug,
				published: certification.published,
				updatedAt: certification.updatedAt
			})
			.from(certification)
			.where(eq(certification.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
			.for('update');
		return row ?? null;
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current) => `Delete the published certification ${current?.slug ?? input.id}`,
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		}
		if (!(await deleteCertification(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'certification.deleted',
			...audited(ctx, input.id),
			// Only a confirmed delete has anything to say: a console delete keeps the
			// event without meta.
			meta: ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : undefined
		});
		return { deleted: true as const };
	}
});

export const CERTIFICATION_OPERATIONS = [
	listCertifications,
	getCertification,
	createCertificationOp,
	updateCertificationOp,
	setCertificationTranslations,
	deleteCertificationOp
];
