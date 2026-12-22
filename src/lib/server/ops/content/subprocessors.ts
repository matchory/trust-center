import { m } from '#lib/paraglide/messages.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createSubprocessor,
	deleteSubprocessor,
	getSubprocessorForAdmin,
	listSubprocessorsForAdmin,
	setSubprocessorTranslation,
	updateSubprocessor
} from '../../content/subprocessors';
import type { Db } from '../../db';
import { subprocessor } from '../../db/schema';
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
	quoted,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	webAddress,
	withIsoUpdatedAt
} from './shared';

const subprocessorAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	legalEntity: z.string(),
	country: z.string(),
	region: z.string(),
	hostingProvider: z.string().nullable(),
	dpaUrl: z.string().nullable(),
	startedAt: z.string().nullable(),
	endedAt: z.string().nullable(),
	published: z.boolean(),
	position: z.number(),
	coverage: z.enum(['addition-unannounced', 'removal-unannounced']).nullable(),
	translations: z.array(
		z.object({ locale: z.string(), purpose: z.string(), dataCategories: z.string() })
	),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

const withDays = <T extends { startedAt: Date | null; endedAt: Date | null; updatedAt: Date }>(
	row: T
) => ({ ...withIsoUpdatedAt(row), startedAt: day(row.startedAt), endedAt: day(row.endedAt) });

async function adminShape(db: Db, id: string) {
	const row = await getSubprocessorForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withDays(row);
}

async function nameOf(db: Db, id: string) {
	const [row] = await db
		.select({ name: subprocessor.name })
		.from(subprocessor)
		.where(eq(subprocessor.id, id));
	return row?.name ?? null;
}

const TRANSLATED = { required: ['purpose', 'dataCategories'] } as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setSubprocessorTranslation(db, id, locale, {
			purpose: entry.purpose!,
			dataCategories: entry.dataCategories!
		});
	}
}

const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'subprocessor',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

const country = z
	.string()
	.trim()
	.regex(/^[A-Z]{2}$/);

export const listSubprocessors = defineOperation({
	name: 'subprocessors.list',
	title: 'List subprocessors',
	summary: 'List every subprocessor, published or not, with its translations.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(subprocessorAdmin),
	run: async (ctx) => (await listSubprocessorsForAdmin(ctx.db)).map(withDays)
});

export const getSubprocessor = defineOperation({
	name: 'subprocessors.get',
	title: 'Get subprocessor',
	summary: 'Read one subprocessor, including the updatedAt an update must send back.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: subprocessorAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createSubprocessorOp = defineOperation({
	name: 'subprocessors.create',
	title: 'Create subprocessor',
	summary:
		'Create an unpublished subprocessor. The country is an upper-case ISO 3166-1 alpha-2 code. It takes its purpose and data categories per locale. Without a slug, one is made from the name.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField.optional(),
		name: textField(SHORT_TEXT_MAX).trim().min(1),
		legalEntity: textField(SHORT_TEXT_MAX).trim().min(1),
		country,
		region: textField(SHORT_TEXT_MAX).trim().min(1),
		translations: translationsInput.optional()
	}),
	output: subprocessorAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const slug = await createSlug(ctx.db, subprocessor.slug, input.slug, input.name);
		const id = await createSubprocessor(ctx.db, {
			slug,
			name: input.name,
			legalEntity: input.legalEntity,
			country: input.country,
			region: input.region,
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null
		});
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'subprocessor.created',
			...audited(ctx, id),
			meta: { slug, name: input.name, country: input.country }
		});
		return adminShape(ctx.db, id);
	}
});

const toDate = (value: string | null) => (value ? new Date(value) : null);

const UPDATE_COMPARED = [
	'slug',
	'name',
	'legalEntity',
	'country',
	'region',
	'position',
	'hostingProvider',
	'dpaUrl',
	'startedAt',
	'endedAt'
] as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	name: m.pending_field_name,
	legalEntity: m.pending_field_legal_entity,
	country: m.pending_field_country,
	region: m.pending_field_region,
	position: () => 'position',
	hostingProvider: m.pending_field_hosting_provider,
	dpaUrl: m.pending_field_dpa_url,
	startedAt: m.pending_field_start_date,
	endedAt: m.pending_field_end_date
} as const;

export const updateSubprocessorOp = defineOperation({
	name: 'subprocessors.update',
	title: 'Update subprocessor',
	summary:
		"Change a subprocessor's slug, name, legal entity, country, region, position, published flag, hosting provider and DPA URL (null for none), and the dates it started and ended (YYYY-MM-DD, null for none). Publishing, withdrawing, and setting, changing or clearing the end date of a published subprocessor each wait for your person and must be the only change. When an admin has put subprocessors under review, any change to a published one waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		name: textField(SHORT_TEXT_MAX).trim().min(1),
		legalEntity: textField(SHORT_TEXT_MAX).trim().min(1),
		country,
		region: textField(SHORT_TEXT_MAX).trim().min(1),
		position: positionField,
		published: z.boolean(),
		hostingProvider: optionalText(SHORT_TEXT_MAX),
		dpaUrl: webAddress,
		startedAt: optionalDate,
		endedAt: optionalDate
	}),
	output: subprocessorAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: subprocessor.slug,
				name: subprocessor.name,
				legalEntity: subprocessor.legalEntity,
				country: subprocessor.country,
				region: subprocessor.region,
				position: subprocessor.position,
				published: subprocessor.published,
				hostingProvider: subprocessor.hostingProvider,
				dpaUrl: subprocessor.dpaUrl,
				startedAt: subprocessor.startedAt,
				endedAt: subprocessor.endedAt,
				updatedAt: subprocessor.updatedAt
			})
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		return row
			? {
					...row,
					startedAt: day(row.startedAt),
					endedAt: day(row.endedAt),
					label: quoted(row.name, row.slug)
				}
			: null;
	},
	// An end date moves the entry between the portal's two lists, so it is decided as the flag is.
	agent: (input, current) => {
		if (!current) return 'allowed';
		const publishing = input.published !== current.published;
		const ending = current.published && input.endedAt !== current.endedAt;
		if (!publishing && !ending) return 'allowed';
		const others = UPDATE_COMPARED.filter((key) => publishing || key !== 'endedAt');
		if (others.some((key) => input[key] !== current[key])) {
			throw new OpError('invalid', {
				field: publishing ? 'published' : 'endedAt',
				detail: publishing
					? 'publishing or withdrawing must change nothing else; save the other changes first, then ask for the publish alone'
					: 'an end date on a published subprocessor must change nothing else; save the other changes first, then ask for the end date alone'
			});
		}
		return 'confirm';
	},
	review: {
		type: 'subprocessors',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		if (!current || input.published !== current.published) {
			return (input.published ? m.pending_publish : m.pending_withdraw)(
				{ item: m.pending_item_subprocessor({ label }, { locale }) },
				{ locale }
			);
		}
		const item = m.pending_item_subprocessor_published({ label }, { locale });
		if (input.endedAt === current.endedAt) {
			return reviewedChange(item, changesOf(input, current, REVIEWED, [], locale), locale);
		}
		return input.endedAt
			? m.pending_subprocessor_end({ item, date: input.endedAt }, { locale })
			: m.pending_subprocessor_reopen({ item }, { locale });
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
		const meta = {
			slug: input.slug,
			name: input.name,
			legalEntity: input.legalEntity,
			country: input.country,
			region: input.region,
			position: input.position,
			published: input.published,
			hostingProvider: input.hostingProvider,
			dpaUrl: input.dpaUrl,
			startedAt: toDate(input.startedAt),
			endedAt: toDate(input.endedAt)
		};
		await updateSubprocessor(ctx.db, input.id, meta);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('subprocessor', meta, (data) => data.published),
			...audited(ctx, input.id),
			meta: { ...meta, ...ctx.confirmation }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setSubprocessorTranslations = defineOperation({
	name: 'subprocessors.set_translations',
	title: 'Set subprocessor translations',
	summary:
		"Write a subprocessor's purpose and data categories (both required) per locale. A locale left out is unchanged. When an admin has put subprocessors under review, a change to a published one waits for your person.",
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: subprocessorAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: subprocessor.slug,
				name: subprocessor.name,
				published: subprocessor.published,
				updatedAt: subprocessor.updatedAt
			})
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		return row ? { ...row, label: quoted(row.name, row.slug) } : null;
	},
	review: { type: 'subprocessors', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_subprocessor_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updateSubprocessor(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('subprocessor'),
			...audited(ctx, input.id),
			meta: { name: await nameOf(ctx.db, input.id), locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteSubprocessorOp = defineOperation({
	name: 'subprocessors.delete',
	title: 'Delete subprocessor',
	summary:
		'Delete a subprocessor and its translations. Deleting a published one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: subprocessor.slug,
				name: subprocessor.name,
				published: subprocessor.published,
				updatedAt: subprocessor.updatedAt
			})
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id))
			.for('update');
		if (!row) return null;
		return { ...row, label: quoted(row.name, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{
				item: m.pending_item_subprocessor_published(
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
			await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
		}
		const name = await nameOf(ctx.db, input.id);
		if (!(await deleteSubprocessor(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'subprocessor.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

export const SUBPROCESSOR_OPERATIONS = [
	listSubprocessors,
	getSubprocessor,
	createSubprocessorOp,
	updateSubprocessorOp,
	setSubprocessorTranslations,
	deleteSubprocessorOp
];
