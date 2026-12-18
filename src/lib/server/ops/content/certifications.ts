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
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	optionalDate,
	optionalText,
	pinUpdatedAt,
	positionField,
	publishOnly,
	quoted,
	readTranslationInput,
	reviewedChange,
	reviewedText,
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

/** The framework of one certification, or null when there is no such row. */
async function frameworkOf(db: Db, id: string) {
	const [row] = await db
		.select({ framework: certification.framework })
		.from(certification)
		.where(eq(certification.id, id));
	return row?.framework ?? null;
}

const TRANSLATED = { required: ['scope'] } as const;

/** What `certifications.update` names when it waits under review; the flag has its own rule. */
const REVIEWED = {
	slug: 'web address',
	framework: 'framework',
	issuer: 'issuer',
	position: 'position',
	certificateDocumentId: 'certificate document',
	validFrom: 'valid from',
	validUntil: 'valid until'
} as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setCertificationTranslation(db, id, locale, { scope: entry.scope! });
	}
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
	scope: 'content:read',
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
	// A new certification is never public (the console's create form has no
	// published flag), so creating one needs nobody's confirmation.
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
		"Change a certification's slug, framework, issuer (null for none), position, published flag, certificate document and validity dates (YYYY-MM-DD, null for none). When an admin has put certifications under review, any change to a published one waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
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
		return row
			? {
					...row,
					validFrom: day(row.validFrom),
					validUntil: day(row.validUntil),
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
				'position',
				'certificateDocumentId',
				'validFrom',
				'validUntil'
			],
			field: 'published'
		}),
	review: {
		type: 'certifications',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current) =>
		current && input.published === current.published
			? reviewedChange(
					`published certification ${current.label}`,
					changesOf(input, current, REVIEWED, ['certificateDocumentId'])
				)
			: `${input.published ? 'Publish' : 'Withdraw'} the certification ${current?.label ?? input.slug}`,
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
	summary:
		"Write a certification's scope (required) per locale. A locale left out is unchanged. When an admin has put certifications under review, a change to a published one waits for your person.",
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
		return row ? { ...row, label: quoted(row.framework, row.slug) } : null;
	},
	review: { type: 'certifications', when: (_input, current) => !!current?.published },
	describe: (input, current) =>
		reviewedText(
			`published certification ${current?.label ?? input.id}`,
			readTranslationInput(input.translations, TRANSLATED).keys()
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updateCertification(ctx.db, input.id, {});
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
	// Deleting a published certification takes it off the portal: a change of
	// what visitors see, which is the person's to confirm, as a withdrawal is.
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
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
			.for('update');
		if (!row) return null;
		return { ...row, label: quoted(row.framework, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current) => `Delete the published certification ${current?.label ?? input.id}`,
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, certification, input.id, input.expectedUpdatedAt);
		}
		// Read before the row goes: the event names what was deleted, as it read.
		const name = await frameworkOf(ctx.db, input.id);
		if (!(await deleteCertification(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'certification.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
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
