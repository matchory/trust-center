import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '../sentences';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { MarkdownNotInSubset, parseAgreementBody } from '../../../markdown/subset';
import { translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import { groupByKey } from '../../collections';
import { getConfig } from '../../config';
import type { Db } from '../../db';
import {
	ndaTemplate,
	ndaTemplateBody,
	ndaTemplateTranslation,
	ndaTemplateVersion
} from '../../db/schema';
import { slugField } from '../../slug';
import {
	createTemplate,
	createVersion,
	getTemplate,
	listTemplates,
	publishVersion,
	retireVersion,
	setTemplateTranslation,
	setVersionBody,
	templateSchema,
	updateTemplate,
	VersionIncomplete,
	type AdminTemplateDetail
} from '../../nda/templates';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	EMPTIED,
	notRemovable,
	AGREEMENT_BODY_MAX,
	auditName,
	changesOf,
	createSlug,
	expectedUpdatedAt,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	pinUpdatedAt,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	textField,
	storedLocales,
	translationsInput,
	withIsoUpdatedAt
} from './shared';
import {
	deleteTranslation,
	deleteTranslationOperation,
	localeField,
	removalSummary
} from './translation-removal';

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

const namesOfTemplate = (db: Db, id: string) =>
	namesOf(db, ndaTemplateTranslation.templateId, ndaTemplateTranslation.name, id);

const TRANSLATED = {
	table: ndaTemplate,
	owner: ndaTemplateTranslation.templateId,
	required: ['name'],
	optional: ['description']
} as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setTemplateTranslation(db, id, locale, {
			name: entry.name!,
			description: entry.description ?? null
		});
	}
}

const audited = (ctx: OpContext, subjectType: string, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType,
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

const versionItem = (current: { version: number; label: string }, locale: Locale) =>
	m.pending_item_agreement_version({ version: current.version, label: current.label }, { locale });

async function templateCurrent(ctx: OpContext, id: string) {
	const [row] = await ctx.db
		.select({ slug: ndaTemplate.slug, updatedAt: ndaTemplate.updatedAt })
		.from(ndaTemplate)
		.where(eq(ndaTemplate.id, id));
	if (!row) return null;
	const published = await ctx.db.$count(
		ndaTemplateVersion,
		and(eq(ndaTemplateVersion.templateId, id), isNotNull(ndaTemplateVersion.effectiveFrom))
	);
	return {
		...row,
		published: published > 0,
		label: named(await namesOfTemplate(ctx.db, id), ctx.locale, row.slug)
	};
}

export const listAgreements = defineOperation({
	name: 'agreements.list',
	title: 'List agreements',
	summary:
		'List every agreement template with its names per locale and the version in force, if any.',
	role: 'admin',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(templateRow),
	run: async (ctx) => (await listTemplates(ctx.db, getConfig().locales)).map(withIsoUpdatedAt)
});

export const getAgreement = defineOperation({
	name: 'agreements.get',
	title: 'Get agreement',
	summary:
		'Read one agreement template with every version and its body per locale, including the updatedAt an update must send back.',
	role: 'admin',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: templateAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createAgreement = defineOperation({
	name: 'agreements.create',
	title: 'Create agreement',
	summary:
		'Create an agreement template with no versions, with its name (and description) per locale. Without a slug, one is made from the name in the default locale. Draft its text with agreements.create_version.',
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField.optional(),
		translations: translationsInput.optional()
	}),
	output: templateAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const names = namesFromInput(values, 'name');
		const name = auditName(names);
		const slug = await createSlug(ctx.db, ndaTemplate.slug, input.slug, name);
		const id = await createTemplate(ctx.db, { slug });
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'nda_template.created',
			...audited(ctx, 'nda_template', id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateAgreement = defineOperation({
	name: 'agreements.update',
	title: 'Update agreement',
	summary:
		"Change an agreement template's slug. When an admin has put agreements under review, a change to one with a published version waits for your person.",
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: templateSchema.extend({ id: z.string().uuid(), expectedUpdatedAt }),
	output: templateAdmin,
	current: (ctx, input) => templateCurrent(ctx, input.id),
	review: {
		type: 'agreements',
		when: (input, current) => !!current?.published && input.slug !== current.slug
	},
	describe: (input, current, locale) =>
		reviewedChange(
			m.pending_item_agreement_published({ label: current!.label }, { locale }),
			changesOf(input, current!, { slug: m.pending_field_slug }, [], locale),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, ndaTemplate, input.id, input.expectedUpdatedAt);
		await updateTemplate(ctx.db, input.id, { slug: input.slug });
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: 'nda_template.updated',
			...audited(ctx, 'nda_template', input.id),
			meta: { slug: input.slug, name: auditName(shape.names) }
		});
		return shape;
	}
});

export const setAgreementTranslations = defineOperation({
	name: 'agreements.set_translations',
	title: 'Set agreement translations',
	summary: `Write an agreement template's name (required) and description (optional) per locale. A locale left out is unchanged. ${notRemovable('agreements')} When an admin has put agreements under review, a change to one with a published version waits for your person.`,
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: templateAdmin,
	current: async (ctx, input) => {
		const row = await templateCurrent(ctx, input.id);
		if (row) await readTranslationChange(ctx.db, input, TRANSLATED);
		return row;
	},
	review: { type: 'agreements', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_agreement_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('nda_template'),
			...audited(ctx, 'nda_template', input.id),
			meta: {
				name: auditName(shape.names),
				locales: [...values.keys()]
			}
		});
		return shape;
	}
});

export const createAgreementVersion = defineOperation({
	name: 'agreements.create_version',
	title: 'Create agreement version',
	summary:
		'Start the next version of an agreement template, numbered after the highest so far, as a draft: empty, or with the text of copyFrom, a version of the same agreement.',
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ templateId: z.string().uuid(), copyFrom: z.string().uuid().optional() }),
	output: z.object({ versionId: z.string(), version: z.number() }),
	run: async (ctx, input) => {
		// Without this a missing template surfaces as the version's foreign key.
		const [template] = await ctx.db
			.select({ id: ndaTemplate.id })
			.from(ndaTemplate)
			.where(eq(ndaTemplate.id, input.templateId));
		if (!template) throw new OpError('not_found');

		let source: { id: string; version: number } | undefined;
		if (input.copyFrom) {
			[source] = await ctx.db
				.select({ id: ndaTemplateVersion.id, version: ndaTemplateVersion.version })
				.from(ndaTemplateVersion)
				.where(
					and(
						eq(ndaTemplateVersion.id, input.copyFrom),
						eq(ndaTemplateVersion.templateId, input.templateId)
					)
				);
			if (!source) {
				throw new OpError('invalid', {
					field: 'copyFrom',
					detail: 'not a version of this agreement'
				});
			}
		}

		const created = await createVersion(ctx.db, input.templateId);
		if (source) {
			// Copied with its hash: the same bytes already passed the subset check.
			const bodies = await ctx.db
				.select()
				.from(ndaTemplateBody)
				.where(eq(ndaTemplateBody.versionId, source.id));
			if (bodies.length > 0) {
				await ctx.db
					.insert(ndaTemplateBody)
					.values(bodies.map((body) => ({ ...body, versionId: created.versionId })));
			}
		}
		await recordEvent(ctx.db, {
			action: 'nda_template_version.created',
			...audited(ctx, 'nda_template_version', created.versionId),
			meta: { version: created.version, copiedFrom: source?.version ?? null }
		});
		return created;
	}
});

async function versionShape(db: Db, templateId: string, versionId: string) {
	const version = (await adminShape(db, templateId)).versions.find(
		(entry) => entry.id === versionId
	);
	if (!version) throw new OpError('not_found');
	return version;
}

/** `of` the version only, so the join does not lock the template. */
async function lockedVersion(db: Db, versionId: string) {
	const [row] = await db
		.select({
			templateId: ndaTemplateVersion.templateId,
			version: ndaTemplateVersion.version,
			effectiveFrom: ndaTemplateVersion.effectiveFrom,
			retiredAt: ndaTemplateVersion.retiredAt,
			updatedAt: ndaTemplateVersion.updatedAt,
			slug: ndaTemplate.slug
		})
		.from(ndaTemplateVersion)
		.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
		.where(eq(ndaTemplateVersion.id, versionId))
		.for('update', { of: ndaTemplateVersion });
	return row ?? null;
}

async function labelledVersion(ctx: OpContext, versionId: string) {
	const row = await lockedVersion(ctx.db, versionId);
	if (!row) return null;
	const names = await namesOfTemplate(ctx.db, row.templateId);
	return { ...row, label: named(names, ctx.locale, row.slug) };
}

type LockedVersion = Awaited<ReturnType<typeof labelledVersion>>;

async function versionFor(
	ctx: OpContext,
	input: { versionId: string; expectedUpdatedAt?: string }
) {
	if (input.expectedUpdatedAt) {
		await lockCurrent(ctx.db, ndaTemplateVersion, input.versionId, input.expectedUpdatedAt);
	}
	const row = await lockedVersion(ctx.db, input.versionId);
	if (!row) throw new OpError('not_found');
	return row;
}

/** All are checked before any is written, so a bad second locale leaves no first one behind. */
function submittedBodies(bodies: Record<string, string>) {
	const { locales } = getConfig();
	const unknown = Object.keys(bodies).find((locale) => !locales.includes(locale));
	if (unknown) {
		throw new OpError('invalid', {
			field: 'bodies',
			locale: unknown,
			detail: `locale ${unknown} is not enabled`
		});
	}
	const submitted = locales
		.map((locale) => ({ locale, body: (bodies[locale] ?? '').trim() }))
		.filter((entry) => entry.body.length > 0);
	for (const entry of submitted) {
		try {
			parseAgreementBody(entry.body);
		} catch (cause) {
			if (cause instanceof MarkdownNotInSubset) {
				throw new OpError('invalid', {
					field: 'body',
					locale: entry.locale,
					detail: cause.nodeType
				});
			}
			throw cause;
		}
	}
	return submitted;
}

/** A stored text sent empty would be skipped, yet reported as saved. */
async function refuseEmptied(db: Db, versionId: string, bodies: Record<string, string>) {
	const stored = await storedLocales(db, ndaTemplateBody.versionId, versionId);
	const locale = getConfig().locales.find(
		(code) => stored.includes(code) && bodies[code]?.trim() === ''
	);
	if (locale) throw new OpError('invalid', { field: 'body', locale, ...EMPTIED });
}

const versionInput = z.object({
	versionId: z.string().uuid(),
	expectedUpdatedAt: expectedUpdatedAt.optional()
});

export const setAgreementBody = defineOperation({
	name: 'agreements.set_body',
	title: 'Set agreement version text',
	summary:
		"Write a version's text (Markdown, in the agreement subset) per locale. A locale left out is unchanged, and one with no text yet may be sent empty. Emptying a text does not remove it: one that exists is refused when sent empty, and agreements.delete_body removes one. The text of a published version cannot change: start a new version with agreements.create_version, with copyFrom to begin from its text.",
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({
		versionId: z.string().uuid(),
		expectedUpdatedAt,
		bodies: z.record(z.string(), textField(AGREEMENT_BODY_MAX))
	}),
	output: versionAdmin,
	run: async (ctx, input) => {
		const row = await lockedVersion(ctx.db, input.versionId);
		if (!row) throw new OpError('not_found');
		// Before the version check: publishing moves `updated_at`, and "stale" would hide the reason.
		if (row.effectiveFrom) {
			throw new OpError('precondition', { field: 'body', detail: 'published' });
		}
		await lockCurrent(ctx.db, ndaTemplateVersion, input.versionId, input.expectedUpdatedAt);
		const submitted = submittedBodies(input.bodies);
		await refuseEmptied(ctx.db, input.versionId, input.bodies);
		if (submitted.length === 0) return versionShape(ctx.db, row.templateId, input.versionId);

		for (const entry of submitted) {
			await setVersionBody(ctx.db, input.versionId, entry.locale, entry.body);
		}

		await recordEvent(ctx.db, {
			action: 'nda_template_version.updated',
			...audited(ctx, 'nda_template_version', input.versionId),
			meta: {
				locales: submitted.map((entry) => entry.locale),
				...ctx.confirmation
			}
		});
		return versionShape(ctx.db, row.templateId, input.versionId);
	}
});

export const deleteAgreementBodyOp = defineOperation({
	name: 'agreements.delete_body',
	title: 'Remove agreement version text',
	summary:
		"Remove a version's text in one locale. It cannot be undone, and a locale with no text is not found. The text of a published version cannot be removed.",
	role: 'admin',
	scope: 'content:write',
	destructive: true,
	agent: 'allowed',
	input: z.object({
		versionId: z.string().uuid(),
		expectedUpdatedAt,
		locale: localeField
	}),
	output: versionAdmin,
	run: async (ctx, input) => {
		const row = await lockedVersion(ctx.db, input.versionId);
		if (!row) throw new OpError('not_found');
		if (row.effectiveFrom) {
			throw new OpError('precondition', { field: 'body', detail: 'published' });
		}
		await lockCurrent(ctx.db, ndaTemplateVersion, input.versionId, input.expectedUpdatedAt);
		if (
			!(await deleteTranslation(ctx.db, ndaTemplateBody.versionId, input.versionId, input.locale))
		) {
			throw new OpError('not_found');
		}
		await ctx.db
			.update(ndaTemplateVersion)
			.set({ updatedAt: new Date() })
			.where(eq(ndaTemplateVersion.id, input.versionId));
		await recordEvent(ctx.db, {
			action: 'nda_template_version.translation_removed',
			...audited(ctx, 'nda_template_version', input.versionId),
			meta: { locales: [input.locale] }
		});
		return versionShape(ctx.db, row.templateId, input.versionId);
	}
});

export const publishAgreementVersion = defineOperation({
	name: 'agreements.publish_version',
	title: 'Publish agreement version',
	summary:
		'Publish a version once it has a text in every enabled locale: requesters are asked to sign it from then on, those who signed another version included. Its text can no longer change after that. Waits for your person.',
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: versionInput,
	output: versionAdmin,
	current: async (ctx, input) => {
		const row = await labelledVersion(ctx, input.versionId);
		if (!row) return null;
		const bodies = await ctx.db
			.select({ locale: ndaTemplateBody.locale })
			.from(ndaTemplateBody)
			.where(eq(ndaTemplateBody.versionId, input.versionId));
		const have = new Set(bodies.map((body) => body.locale));
		return { ...row, complete: getConfig().locales.every((locale) => have.has(locale)) };
	},
	agent: (_input, current) =>
		current && !current.effectiveFrom && current.complete ? 'confirm' : 'allowed',
	describe: (_input, current, locale) =>
		m.pending_agreement_publish({ item: versionItem(current!, locale) }, { locale }),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await versionFor(ctx, input);
		// Publishing again would move `effective_from`, which can change the version in force.
		if (row.effectiveFrom) {
			throw new OpError('precondition', { field: 'publish', detail: 'already-published' });
		}
		try {
			await publishVersion(ctx.db, input.versionId, getConfig().locales);
		} catch (cause) {
			if (cause instanceof VersionIncomplete) {
				throw new OpError('precondition', { field: 'publish', detail: 'incomplete' });
			}
			throw cause;
		}
		await recordEvent(ctx.db, {
			action: 'nda_template_version.published',
			...audited(ctx, 'nda_template_version', input.versionId),
			meta: { ...ctx.confirmation }
		});
		return versionShape(ctx.db, row.templateId, input.versionId);
	}
});

export const retireAgreementVersion = defineOperation({
	name: 'agreements.retire_version',
	title: 'Retire agreement version',
	summary:
		'Retire a published version: requesters are no longer asked to sign it, and the version published before it is in force again if it is complete. Waits for your person.',
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	input: versionInput,
	output: versionAdmin,
	current: (ctx, input) => labelledVersion(ctx, input.versionId),
	agent: (_input, current: LockedVersion) =>
		current?.effectiveFrom && !current.retiredAt ? 'confirm' : 'allowed',
	describe: (_input, current, locale) =>
		m.pending_agreement_retire({ item: versionItem(current!, locale) }, { locale }),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await versionFor(ctx, input);
		if (!row.effectiveFrom) {
			throw new OpError('precondition', { field: 'retire', detail: 'not-published' });
		}
		if (await retireVersion(ctx.db, row.templateId, input.versionId)) {
			await recordEvent(ctx.db, {
				action: 'nda_template_version.retired',
				...audited(ctx, 'nda_template_version', input.versionId),
				meta: {
					version: row.version,
					...ctx.confirmation
				}
			});
		}
		return versionShape(ctx.db, row.templateId, input.versionId);
	}
});

export const deleteAgreementTranslationOp = deleteTranslationOperation({
	name: 'agreements.delete_translation',
	title: 'Remove agreement translation',
	summary: removalSummary(
		"an agreement template's name and description",
		'On an agreement with a published version it'
	),
	role: 'admin',
	table: ndaTemplate,
	owner: ndaTemplateTranslation.templateId,
	action: 'nda_template',
	subjectType: 'nda_template',
	output: templateAdmin,
	published: async (ctx, row) =>
		(await ctx.db.$count(
			ndaTemplateVersion,
			and(eq(ndaTemplateVersion.templateId, row.id), isNotNull(ndaTemplateVersion.effectiveFrom))
		)) > 0,
	label: async (ctx, row) => named(await namesOfTemplate(ctx.db, row.id), ctx.locale, row.slug),
	item: m.pending_item_agreement_published,
	auditName: async (db, id) => auditName(await namesOfTemplate(db, id)),
	touch: (db, id) =>
		db.update(ndaTemplate).set({ updatedAt: new Date() }).where(eq(ndaTemplate.id, id)),
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const AGREEMENT_OPERATIONS = [
	listAgreements,
	getAgreement,
	createAgreement,
	updateAgreement,
	setAgreementTranslations,
	deleteAgreementTranslationOp,
	createAgreementVersion,
	setAgreementBody,
	deleteAgreementBodyOp,
	publishAgreementVersion,
	retireAgreementVersion
];
