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
	VersionImmutable,
	VersionIncomplete,
	type AdminTemplateDetail
} from '../../nda/templates';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	EMPTIED,
	NOT_REMOVABLE,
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

/** A template's name per locale: what a requester and the console read it by. */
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

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, subjectType: string, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType,
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

// --- Templates --------------------------------------------------------------

// Admin only, reads included, matching the console's `ADMIN_ONLY_ROUTES`.

/** A version of an agreement, as a pending action names it. */
const versionItem = (current: { version: number; label: string }, locale: Locale) =>
	m.pending_item_agreement_version({ version: current.version, label: current.label }, { locale });

/** Published once any version has been, since requesters may be asked to sign it. */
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
	// A template with no version in force is shown to nobody: no requester is
	// asked to accept it until a person publishes a version.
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
		// A template has no published state, so the console's `saveMetaAction`
		// always named this `.updated`.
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
	summary: `Write an agreement template's name (required) and description (optional) per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put agreements under review, a change to one with a published version waits for your person.`,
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

// --- Versions ---------------------------------------------------------------

export const createAgreementVersion = defineOperation({
	name: 'agreements.create_version',
	title: 'Create agreement version',
	summary:
		'Start the next version of an agreement template, numbered after the highest so far, as a draft: empty, or with the text of copyFrom, a version of the same agreement.',
	role: 'admin',
	scope: 'content:write',
	// A draft is shown to nobody until it is published, whatever text it
	// starts with.
	agent: 'allowed',
	input: z.object({ templateId: z.string().uuid(), copyFrom: z.string().uuid().optional() }),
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

		// The version a draft starts from must be this agreement's: another's text
		// copied in would read as this agreement's own history.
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
			// Copied as stored, hash included: the bytes are the same bytes, and
			// the subset check they passed is the one they would pass again.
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
			// The version number its text came from, null for an empty draft.
			meta: { version: created.version, copiedFrom: source?.version ?? null }
		});
		return created;
	}
});

/** One version as `agreements.get` shows it, which is what a version's operations return. */
async function versionShape(db: Db, templateId: string, versionId: string) {
	const version = (await adminShape(db, templateId)).versions.find(
		(entry) => entry.id === versionId
	);
	if (!version) throw new OpError('not_found');
	return version;
}

/**
 * The version, locked, with what an agent's mode and a pending action's
 * description are decided from. `of` the version only: the join reads the
 * template's slug and has no business holding its row against an edit. The
 * label is the template's name in the caller's locale, which the description
 * quotes.
 */
async function lockedVersion(db: Db, versionId: string) {
	const [row] = await db
		.select({
			templateId: ndaTemplateVersion.templateId,
			version: ndaTemplateVersion.version,
			effectiveFrom: ndaTemplateVersion.effectiveFrom,
			firstAcceptedAt: ndaTemplateVersion.firstAcceptedAt,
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

/**
 * The locked version with the agreement's name its pending action quotes. Only
 * `current` needs it: `describe` is its one reader, so the runs that relock the
 * version do not read the names again.
 */
async function labelledVersion(ctx: OpContext, versionId: string) {
	const row = await lockedVersion(ctx.db, versionId);
	if (!row) return null;
	const names = await namesOfTemplate(ctx.db, row.templateId);
	return { ...row, label: named(names, ctx.locale, row.slug) };
}

type LockedVersion = Awaited<ReturnType<typeof labelledVersion>>;

/**
 * The version a publish or retire runs on, checked against what the caller
 * saw when it sent one. It is optional: the console's buttons send none, and
 * a pending action always carries the one its description was read with
 * (`pinUpdatedAt`).
 */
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

/**
 * The bodies a `set_body` writes: in the enabled locales' order, trimmed,
 * empty ones skipped: `refuseEmptied` says which may be. Every one is
 * checked against the subset here, before any is written and before an
 * agent's mode is decided, so a bad second locale leaves no first one behind
 * and a body nobody could publish is never put to a person.
 */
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

/**
 * A text the version already has cannot be sent empty: skipped, the save would
 * say it was done with the text still there. Asked in `current` as well as in
 * `run`, so an agent is refused at once and its person never asked. The
 * caller's version is checked first, as `readTranslationChange` does.
 */
async function refuseEmptied(
	db: Db,
	input: { versionId: string; expectedUpdatedAt: string; bodies: Record<string, string> }
) {
	const { versionId, bodies } = input;
	await lockCurrent(db, ndaTemplateVersion, versionId, input.expectedUpdatedAt);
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
		"Write a version's text (Markdown, in the agreement subset) per locale. A locale left out is unchanged, and one with no text yet may be sent empty. A text cannot be removed: one that exists is refused when sent empty. The text of a published version waits for your person; a version somebody has accepted cannot change.",
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: z.object({
		versionId: z.string().uuid(),
		expectedUpdatedAt,
		bodies: z.record(z.string(), textField(AGREEMENT_BODY_MAX))
	}),
	output: versionAdmin,
	current: async (ctx, input) => {
		const row = await labelledVersion(ctx, input.versionId);
		// An accepted version is refused by `run`, whatever the call carries.
		if (row && !row.firstAcceptedAt) await refuseEmptied(ctx.db, input);
		return row;
	},
	// The next requester signs whatever a published version says, retired or
	// not (spec §The table): the owner's decision is that its text waits for
	// the person. A draft is shown to nobody, and a call with no text changes
	// none. An accepted version is refused for everyone by `run`, so it is not
	// put to a person who could only confirm a refusal; a missing one is `run`'s
	// not-found for the same reason.
	agent: (input, current: LockedVersion) => {
		const submitted = submittedBodies(input.bodies);
		return current?.effectiveFrom && !current.firstAcceptedAt && submitted.length > 0
			? 'confirm'
			: 'allowed';
	},
	describe: (_input, current, locale) =>
		m.pending_agreement_text({ item: versionItem(current!, locale) }, { locale }),
	// The version moves with its text, so a change confirmed after another
	// one fails as stale rather than overwriting what the person never read.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, ndaTemplateVersion, input.versionId, input.expectedUpdatedAt);
		const submitted = submittedBodies(input.bodies);
		// `firstAcceptedAt` is set by acceptance without moving `updated_at`, so a
		// pending change confirmed after somebody signed passes the version check
		// above and is refused here, under the row's lock.
		const row = (await lockedVersion(ctx.db, input.versionId))!;
		if (row.firstAcceptedAt) {
			throw new OpError('precondition', { field: 'body', detail: 'immutable' });
		}
		await refuseEmptied(ctx.db, input);
		// No text in the call changes nothing, so the append-only log records
		// nothing either: an empty save is not an edit.
		if (submitted.length === 0) return versionShape(ctx.db, row.templateId, input.versionId);

		for (const entry of submitted) {
			try {
				await setVersionBody(ctx.db, input.versionId, entry.locale, entry.body);
			} catch (cause) {
				if (cause instanceof VersionImmutable) {
					throw new OpError('precondition', { field: 'body', detail: 'immutable' });
				}
				throw cause;
			}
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

export const publishAgreementVersion = defineOperation({
	name: 'agreements.publish_version',
	title: 'Publish agreement version',
	summary:
		'Publish a version once it has a text in every enabled locale: requesters are asked to sign it from then on. Waits for your person.',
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
	// Publishing decides what every requester from now on signs (spec §The
	// table). A version that is missing, already published, or without a text
	// in an enabled locale is refused by `run` for everyone, so there is
	// nothing to put to a person.
	agent: (_input, current) =>
		current && !current.effectiveFrom && current.complete ? 'confirm' : 'allowed',
	describe: (_input, current, locale) =>
		m.pending_agreement_publish({ item: versionItem(current!, locale) }, { locale }),
	// The text confirmed is the text published: a body changed in between
	// moves the version and fails the confirmation as stale.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await versionFor(ctx, input);
		// `publishVersion` would only move `effective_from` later, which can
		// reorder which version `effectiveVersion` puts in force.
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
	// Retiring changes what requesters are asked to sign, and can leave them
	// with nothing to sign at all (spec §The table). A version that is
	// missing, a draft, or already retired is refused or left as it is by
	// `run` for everyone, so there is nothing to put to a person.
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
		// Already retired: a double submit, or a form from a stale tab. Nothing
		// changed, so the append-only log records nothing.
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

export const AGREEMENT_OPERATIONS = [
	listAgreements,
	getAgreement,
	createAgreement,
	updateAgreement,
	setAgreementTranslations,
	createAgreementVersion,
	setAgreementBody,
	publishAgreementVersion,
	retireAgreementVersion
];
