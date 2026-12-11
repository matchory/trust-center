import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import { groupByKey } from '../../collections';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import { ndaTemplate, ndaTemplateBody, ndaTemplateVersion } from '../../db/schema';
import {
	createTemplate,
	createVersion,
	getTemplate,
	listTemplates,
	setTemplateTranslation,
	templateSchema,
	updateTemplate,
	type AdminTemplateDetail
} from '../../nda/templates';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	expectedUpdatedAt,
	lockCurrent,
	readTranslationInput,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The agreement editor's actions as operations (operations phase 2 spec), one
 * to one with `admin/agreements/*`, so their audit events are the console's
 * events. Every content section is open to approvers, so every operation here
 * needs `approver`.
 */

const templateRow = z.object({
	id: z.string(),
	slug: z.string(),
	updatedAt: z.string(),
	names: z.record(z.string(), z.string()),
	effectiveVersionNumber: z.number().nullable(),
	blockedLocales: z.array(z.string())
});

const versionAdmin = z.object({
	id: z.string(),
	version: z.number(),
	effectiveFrom: z.string().nullable(),
	firstAcceptedAt: z.string().nullable(),
	retiredAt: z.string().nullable(),
	updatedAt: z.string(),
	locales: z.array(z.string()),
	bodies: z.record(z.string(), z.object({ bodyMd: z.string() }))
});

const templateAdmin = templateRow.extend({
	descriptions: z.record(z.string(), z.string()),
	versions: z.array(versionAdmin)
});

const iso = (date: Date | null) => date?.toISOString() ?? null;

/**
 * The template as the editor shows it, plus every version's text: an agent
 * drafting the next version reads the last one's, which the console shows a
 * page further down.
 */
async function adminShape(db: Db, id: string) {
	const row: AdminTemplateDetail | null = await getTemplate(db, id, getConfig().locales);
	if (!row) throw new OpError('not_found');
	const bodies = await db
		.select({
			versionId: ndaTemplateBody.versionId,
			locale: ndaTemplateBody.locale,
			bodyMd: ndaTemplateBody.bodyMd
		})
		.from(ndaTemplateBody)
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaTemplateBody.versionId))
		.where(eq(ndaTemplateVersion.templateId, id));
	const byVersion = groupByKey(bodies, (body) => body.versionId);
	return {
		...withIsoUpdatedAt(row),
		versions: row.versions.map((version) => ({
			...withIsoUpdatedAt(version),
			effectiveFrom: iso(version.effectiveFrom),
			firstAcceptedAt: iso(version.firstAcceptedAt),
			retiredAt: iso(version.retiredAt),
			bodies: Object.fromEntries(
				(byVersion.get(version.id) ?? []).map((body) => [body.locale, { bodyMd: body.bodyMd }])
			)
		}))
	};
}

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, subjectType: string, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType,
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

// --- Templates --------------------------------------------------------------

export const listAgreements = defineOperation({
	name: 'agreements.list',
	summary:
		'List every agreement template with its names per locale and the version in force, if any.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(templateRow),
	run: async (ctx) => (await listTemplates(ctx.db, getConfig().locales)).map(withIsoUpdatedAt)
});

export const getAgreement = defineOperation({
	name: 'agreements.get',
	summary:
		'Read one agreement template with every version and its body per locale, including the updatedAt an update must send back.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: templateAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createAgreement = defineOperation({
	name: 'agreements.create',
	summary:
		'Create an agreement template with no versions. Name it with agreements.set_translations and draft its text with agreements.create_version.',
	role: 'approver',
	// A template with no version in force is shown to nobody: no requester is
	// asked to accept it until a person publishes a version.
	agent: 'allowed',
	uniqueField: 'slug',
	input: templateSchema,
	output: templateAdmin,
	run: async (ctx, input) => {
		const id = await createTemplate(ctx.db, input);
		await recordEvent(ctx.db, {
			action: 'nda_template.created',
			...audited(ctx, 'nda_template', id),
			meta: { slug: input.slug }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateAgreement = defineOperation({
	name: 'agreements.update',
	summary: "Change an agreement template's slug.",
	role: 'approver',
	agent: 'allowed',
	uniqueField: 'slug',
	input: templateSchema.extend({ id: z.string().uuid(), expectedUpdatedAt }),
	output: templateAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, ndaTemplate, input.id, input.expectedUpdatedAt);
		await updateTemplate(ctx.db, input.id, { slug: input.slug });
		// A template has no published state, so the console's `saveMetaAction`
		// always named this `.updated`.
		await recordEvent(ctx.db, {
			action: 'nda_template.updated',
			...audited(ctx, 'nda_template', input.id),
			meta: { slug: input.slug }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setAgreementTranslations = defineOperation({
	name: 'agreements.set_translations',
	summary:
		"Write an agreement template's name (required) and description (optional) per locale. A locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: templateAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, ndaTemplate, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, {
			required: ['name'],
			optional: ['description']
		});
		// With the name the only required field, the shared rule reads a locale
		// with only a description as untranslated and skips it: the text would be
		// dropped while the call reported success. A filled locale is one with
		// anything in it, and it needs its name.
		const nameless = getConfig().locales.find(
			(locale) =>
				!values.has(locale) && String(input.translations[locale]?.description ?? '').trim()
		);
		if (nameless) {
			throw new OpError('invalid', { field: 'name', locale: nameless, detail: 'required' });
		}
		for (const [locale, entry] of values) {
			await setTemplateTranslation(ctx.db, input.id, locale, {
				name: entry.name!,
				description: entry.description ?? null
			});
		}
		await recordEvent(ctx.db, {
			action: translationAction('nda_template'),
			...audited(ctx, 'nda_template', input.id),
			meta: { locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

// --- Versions ---------------------------------------------------------------

export const createAgreementVersion = defineOperation({
	name: 'agreements.create_version',
	summary:
		'Start the next version of an agreement template, numbered after the highest so far, as an empty draft.',
	role: 'approver',
	// A draft is shown to nobody until it is published.
	agent: 'allowed',
	input: z.object({ templateId: z.string().uuid() }),
	output: z.object({ versionId: z.string(), version: z.number() }),
	run: async (ctx, input) => {
		// `createVersion` locks the template row but does not ask whether it
		// exists; without this a missing template surfaces as the version's
		// foreign key rather than as the template not being there.
		const [template] = await ctx.db
			.select({ id: ndaTemplate.id })
			.from(ndaTemplate)
			.where(eq(ndaTemplate.id, input.templateId));
		if (!template) throw new OpError('not_found');
		const created = await createVersion(ctx.db, input.templateId);
		await recordEvent(ctx.db, {
			action: 'nda_template_version.created',
			...audited(ctx, 'nda_template_version', created.versionId),
			meta: { version: created.version }
		});
		return created;
	}
});

export const AGREEMENT_OPERATIONS = [
	listAgreements,
	getAgreement,
	createAgreement,
	updateAgreement,
	setAgreementTranslations,
	createAgreementVersion
];
