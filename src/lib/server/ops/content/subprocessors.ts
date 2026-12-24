import { m } from '#lib/paraglide/messages.js';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { VENDOR_LOGO_MAX_BYTES } from '../../../content-types';
import { recordEvent } from '../../audit';
import {
	createSubprocessor,
	deleteSubprocessor,
	getSubprocessorForAdmin,
	listSubprocessorsForAdmin,
	reorderSubprocessors,
	setSubprocessorLogo,
	setSubprocessorTranslation,
	updateSubprocessor,
	type AdminSubprocessor,
	touchSubprocessor
} from '../../content/subprocessors';
import { sniffVendorLogoType } from '../../content/vendor-logo-sniff';
import { DOMAIN_MAX, parseDomain } from '../../domain';
import { getStorage, newStorageKey } from '../../storage';
import type { Db } from '../../db';
import { subprocessor, subprocessorTranslation } from '../../db/schema';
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
	lockCurrent,
	optionalDate,
	optionalText,
	movesPublished,
	orderInput,
	pinOrder,
	pinUpdatedAt,
	quoted,
	readTranslationChange,
	readTranslationInput,
	requireOrder,
	reviewedChange,
	reviewedText,
	sameOrder,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	webAddress,
	listed,
	reviewInput,
	reviewOutput,
	reviewWords,
	withIsoDates
} from './shared';
import { markReviewedOperation } from './review-mark';
import { deleteTranslationOperation, removalSummary } from './translation-removal';

const subprocessorAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	legalEntity: z.string(),
	country: z.string(),
	region: z.string(),
	domain: z.string().nullable(),
	logo: z
		.object({
			url: z.string(),
			contentType: z.string(),
			source: z.enum(['uploaded', 'fetched'])
		})
		.nullable(),
	hostingProvider: z.string().nullable(),
	dpaUrl: z.string().nullable(),
	startedAt: z.string().nullable(),
	endedAt: z.string().nullable(),
	published: z.boolean(),
	position: z.number(),
	...reviewOutput,
	coverage: z.enum(['addition-unannounced', 'removal-unannounced']).nullable(),
	translations: z.array(
		z.object({ locale: z.string(), purpose: z.string(), dataCategories: z.string() })
	),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

const withDays = (row: AdminSubprocessor) => ({
	...withIsoDates(row),
	startedAt: utcDay(row.startedAt),
	endedAt: utcDay(row.endedAt)
});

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

const TRANSLATED = {
	table: subprocessor,
	owner: subprocessorTranslation.subprocessorId,
	required: ['purpose', 'dataCategories']
} as const;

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

const domainField = z
	.string()
	.trim()
	.toLowerCase()
	.max(DOMAIN_MAX)
	.refine((value) => parseDomain(value) === value, {
		message: 'a hostname such as acme.example, in ASCII: not a URL, not an IP address'
	})
	.nullable();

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
		"Create an unpublished subprocessor. The country is an upper-case ISO 3166-1 alpha-2 code. The domain, optional, is the vendor's website as a hostname. It takes its purpose and data categories per locale. Without a slug, one is made from the name.",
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
		domain: domainField.optional(),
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
			domain: input.domain ?? null,
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null
		});
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'subprocessor.created',
			...audited(ctx, id),
			meta: { slug, name: input.name, country: input.country, domain: input.domain ?? null }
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
	'domain',
	'hostingProvider',
	'dpaUrl',
	'startedAt',
	'endedAt',
	'ownerStaffId',
	'reviewIntervalDays'
] as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	name: m.pending_field_name,
	legalEntity: m.pending_field_legal_entity,
	country: m.pending_field_country,
	region: m.pending_field_region,
	domain: m.pending_field_website,
	hostingProvider: m.pending_field_hosting_provider,
	dpaUrl: m.pending_field_dpa_url,
	startedAt: m.pending_field_start_date,
	endedAt: m.pending_field_end_date
} as const;
const DESCRIBED = { ...REVIEWED, ...reviewWords } as const;

export const updateSubprocessorOp = defineOperation({
	name: 'subprocessors.update',
	title: 'Update subprocessor',
	summary:
		"Change a subprocessor's slug, name, legal entity, country, region, published flag, website domain (a hostname such as acme.example, null for none), hosting provider and DPA URL (null for none), the dates it started and ended (YYYY-MM-DD, null for none), owner (the staff member reminded when its review is due, null for nobody) and review interval in days (null for no regular review). The order is subprocessors.reorder's. Publishing, withdrawing, and setting, changing or clearing the end date of a published subprocessor each wait for your person and must be the only change. When an admin has put subprocessors under review, any change to a published one but its owner and review interval waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: { subprocessor_owner_staff_id_staff_user_id_fk: 'ownerStaffId' },
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		name: textField(SHORT_TEXT_MAX).trim().min(1),
		legalEntity: textField(SHORT_TEXT_MAX).trim().min(1),
		country,
		region: textField(SHORT_TEXT_MAX).trim().min(1),
		domain: domainField,
		published: z.boolean(),
		hostingProvider: optionalText(SHORT_TEXT_MAX),
		dpaUrl: webAddress,
		startedAt: optionalDate,
		endedAt: optionalDate,
		...reviewInput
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
				domain: subprocessor.domain,
				published: subprocessor.published,
				hostingProvider: subprocessor.hostingProvider,
				dpaUrl: subprocessor.dpaUrl,
				startedAt: subprocessor.startedAt,
				endedAt: subprocessor.endedAt,
				ownerStaffId: subprocessor.ownerStaffId,
				reviewIntervalDays: subprocessor.reviewIntervalDays,
				updatedAt: subprocessor.updatedAt
			})
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		return row
			? {
					...row,
					startedAt: utcDay(row.startedAt),
					endedAt: utcDay(row.endedAt),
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
			return reviewedChange(
				item,
				changesOf(input, current, DESCRIBED, ['ownerStaffId'], locale),
				locale
			);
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
			domain: input.domain,
			published: input.published,
			hostingProvider: input.hostingProvider,
			dpaUrl: input.dpaUrl,
			startedAt: toDate(input.startedAt),
			endedAt: toDate(input.endedAt),
			ownerStaffId: input.ownerStaffId,
			reviewIntervalDays: input.reviewIntervalDays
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
	summary: `Write a subprocessor's purpose and data categories (both required) per locale. A locale left out is unchanged. ${notRemovable('subprocessors')} When an admin has put subprocessors under review, a change to a published one waits for your person.`,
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
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: quoted(row.name, row.slug) };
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
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await touchSubprocessor(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('subprocessor'),
			...audited(ctx, input.id),
			meta: { name: await nameOf(ctx.db, input.id), locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

const LOGO_BASE64_MAX = Math.ceil(VENDOR_LOGO_MAX_BYTES / 3) * 4;

function readLogo(contentBase64: string): { bytes: Uint8Array; contentType: string } {
	const bytes = new Uint8Array(Buffer.from(contentBase64, 'base64'));
	const contentType = sniffVendorLogoType(bytes);
	if (bytes.length > VENDOR_LOGO_MAX_BYTES || !contentType) {
		throw new OpError('invalid', {
			field: 'logo',
			detail:
				bytes.length > VENDOR_LOGO_MAX_BYTES
					? `larger than ${VENDOR_LOGO_MAX_BYTES} bytes`
					: 'not a PNG, WebP, ICO or JPEG image'
		});
	}
	return { bytes, contentType };
}

export const setSubprocessorLogoOp = defineOperation({
	name: 'subprocessors.set_logo',
	title: 'Set subprocessor logo',
	summary: `Set a subprocessor's logo, or remove it with logo null. Send the image as base64 in logo.contentBase64: PNG, WebP, ICO or JPEG (no SVG), at most ${VENDOR_LOGO_MAX_BYTES / 1024} KB; its type is read from the bytes. The portal and the console show it from this server. When an admin has put subprocessors under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		logo: z
			.object({
				contentBase64: z.base64().max(LOGO_BASE64_MAX),
				source: z.enum(['uploaded', 'fetched']).default('uploaded')
			})
			.nullable()
	}),
	output: subprocessorAdmin,
	current: async (ctx, input) => {
		// Before the mode: no person is asked to confirm what `run` refuses.
		if (input.logo) readLogo(input.logo.contentBase64);
		const [row] = await ctx.db
			.select({
				slug: subprocessor.slug,
				name: subprocessor.name,
				published: subprocessor.published,
				hasLogo: sql<boolean>`${subprocessor.logoStorageKey} IS NOT NULL`,
				updatedAt: subprocessor.updatedAt
			})
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		return row ? { ...row, label: quoted(row.name, row.slug) } : null;
	},
	review: {
		type: 'subprocessors',
		when: (input, current) => !!current?.published && (input.logo !== null || current.hasLogo)
	},
	describe: (input, current, locale) =>
		(input.logo ? m.pending_subprocessor_logo : m.pending_subprocessor_logo_remove)(
			{
				item: m.pending_item_subprocessor_published(
					{ label: current?.label ?? input.id },
					{ locale }
				)
			},
			{ locale }
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		if (!input.logo) {
			const row = await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
			if (!row.logoStorageKey) return adminShape(ctx.db, input.id);
			await setSubprocessorLogo(ctx.db, input.id, null);
			ctx.discard([row.logoStorageKey]);
			await recordEvent(ctx.db, {
				action: 'subprocessor.logo_removed',
				...audited(ctx, input.id),
				meta: { name: row.name, ...ctx.confirmation }
			});
			return adminShape(ctx.db, input.id);
		}

		const fromConsole = ctx.actor.kind === 'staff' && ctx.actor.via.kind === 'console';
		const source = fromConsole ? input.logo.source : 'uploaded';
		const { bytes, contentType } = readLogo(input.logo.contentBase64);
		const storage = getStorage();
		const stored = await storage.put(newStorageKey(), bytes);
		try {
			const row = await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
			await setSubprocessorLogo(ctx.db, input.id, {
				storageKey: stored.key,
				contentType,
				sha256: stored.sha256,
				source
			});
			if (row.logoStorageKey) ctx.discard([row.logoStorageKey]);
			await recordEvent(ctx.db, {
				action: 'subprocessor.logo_set',
				...audited(ctx, input.id),
				meta: {
					name: row.name,
					contentType,
					sha256: stored.sha256,
					source,
					...ctx.confirmation
				}
			});
			return adminShape(ctx.db, input.id);
		} catch (cause) {
			// The object is outside the transaction. One orphaned by a later failure is left to the sweep.
			await storage.delete(stored.key).catch(() => {});
			throw cause;
		}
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
		const [row] = await ctx.db
			.select({ name: subprocessor.name, logo: subprocessor.logoStorageKey })
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		const name = row?.name ?? null;
		if (!(await deleteSubprocessor(ctx.db, input.id))) throw new OpError('not_found');
		if (row?.logo) ctx.discard([row.logo]);
		await recordEvent(ctx.db, {
			action: 'subprocessor.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const EVERY_SUBPROCESSOR = 'ids must name every subprocessor, each once';

/**
 * Locked in id order, which no write changes: in position order two reorders could deadlock. `no
 * key update`: a post that refers to a subprocessor must not wait for its row.
 */
async function lockedOrder(db: Db) {
	await db
		.select({ id: subprocessor.id })
		.from(subprocessor)
		.orderBy(asc(subprocessor.id))
		.for('no key update');
	return db
		.select({
			id: subprocessor.id,
			slug: subprocessor.slug,
			name: subprocessor.name,
			published: subprocessor.published
		})
		.from(subprocessor)
		.orderBy(asc(subprocessor.position), asc(subprocessor.name));
}

export const reorderSubprocessorsOp = defineOperation({
	name: 'subprocessors.reorder',
	title: 'Reorder subprocessors',
	summary:
		'Set the order of the subprocessors: ids is every subprocessor, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put subprocessors under review, an order that moves a published subprocessor waits for your person.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	agent: 'allowed',
	input: z.object(orderInput),
	output: z.array(subprocessorAdmin),
	current: async (ctx) => {
		const rows = await lockedOrder(ctx.db);
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			labels: new Map(rows.map((row) => [row.id, quoted(row.name, row.slug)]))
		};
	},
	review: { type: 'subprocessors', when: movesPublished },
	describe: (input, current, locale) =>
		m.pending_reorder_subprocessors(
			{ list: listed(input.ids, current?.labels, locale) },
			{ locale }
		),
	pin: pinOrder(EVERY_SUBPROCESSOR),
	run: async (ctx, input) => {
		const order = (await lockedOrder(ctx.db)).map((row) => row.id);
		requireOrder(input, order, EVERY_SUBPROCESSOR);
		if (!sameOrder(input.ids, order)) {
			await reorderSubprocessors(ctx.db, input.ids);
			await recordEvent(ctx.db, {
				action: 'subprocessor.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'subprocessor',
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { ids: input.ids, ...ctx.confirmation }
			});
		}
		return (await listSubprocessorsForAdmin(ctx.db)).map(withDays);
	}
});

export const deleteSubprocessorTranslationOp = deleteTranslationOperation({
	name: 'subprocessors.delete_translation',
	title: 'Remove subprocessor translation',
	summary: removalSummary(
		"a subprocessor's purpose and data categories",
		'On a published subprocessor it'
	),
	role: 'approver',
	table: subprocessor,
	owner: subprocessorTranslation.subprocessorId,
	action: 'subprocessor',
	subjectType: 'subprocessor',
	output: subprocessorAdmin,
	published: (_ctx, row) => row.published,
	label: (_ctx, row) => quoted(row.name, row.slug),
	item: m.pending_item_subprocessor_published,
	auditName: nameOf,
	touch: touchSubprocessor,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const markSubprocessorReviewed = markReviewedOperation({
	name: 'subprocessors.mark_reviewed',
	noun: 'subprocessor',
	table: subprocessor,
	subjectType: 'subprocessor',
	output: subprocessorAdmin,
	label: (_ctx, row) => quoted(row.name, row.slug),
	item: m.pending_item_subprocessor,
	auditName: nameOf,
	mark: updateSubprocessor,
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const SUBPROCESSOR_OPERATIONS = [
	markSubprocessorReviewed,
	listSubprocessors,
	getSubprocessor,
	createSubprocessorOp,
	updateSubprocessorOp,
	reorderSubprocessorsOp,
	setSubprocessorTranslations,
	deleteSubprocessorTranslationOp,
	setSubprocessorLogoOp,
	deleteSubprocessorOp
];
