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
	updateSubprocessor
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
	NOT_REMOVABLE,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	optionalDate,
	optionalText,
	orderListField,
	pinUpdatedAt,
	quoted,
	readTranslationChange,
	readTranslationInput,
	requireEvery,
	reviewedChange,
	reviewedText,
	sameMembers,
	sameOrder,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	webAddress,
	withIsoUpdatedAt,
	listed
} from './shared';

/**
 * The subprocessors editor's actions as operations (operations spec
 * §Operations), one to one with `admin/subprocessors/*`, so their audit
 * events are the console's events. Every content section is open to
 * approvers, so every operation here needs `approver`.
 */

const subprocessorAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	legalEntity: z.string(),
	country: z.string(),
	region: z.string(),
	domain: z.string().nullable(),
	// Never the storage key: it is the one thing that locates an object.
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
	coverage: z.enum(['addition-unannounced', 'removal-unannounced']).nullable(),
	translations: z.array(
		z.object({ locale: z.string(), purpose: z.string(), dataCategories: z.string() })
	),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

/** The day an operation speaks of; the columns hold midnight UTC. */
const day = utcDay;

const withDays = <T extends { startedAt: Date | null; endedAt: Date | null; updatedAt: Date }>(
	row: T
) => ({ ...withIsoUpdatedAt(row), startedAt: day(row.startedAt), endedAt: day(row.endedAt) });

async function adminShape(db: Db, id: string) {
	const row = await getSubprocessorForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withDays(row);
}

/** The name of one subprocessor, or null when there is no such row. */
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

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'subprocessor',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/**
 * The vendor's website as a hostname in ASCII (`acme.example`), or null:
 * never a URL, an IP address or a single label. The console strips what a
 * pasted address adds and turns an international name into its ASCII form
 * before it sends one; an agent sends the hostname itself.
 */
const domainField = z
	.string()
	.trim()
	.toLowerCase()
	.max(DOMAIN_MAX)
	.refine((value) => parseDomain(value) === value, {
		message: 'a hostname such as acme.example, in ASCII: not a URL, not an IP address'
	})
	.nullable();

/** ISO 3166-1 alpha-2, which Intl.DisplayNames resolves on the portal. */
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
	// A new subprocessor is never public (the console's create form has no
	// published flag), so creating one needs nobody's confirmation.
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

/** Every field `subprocessors.update` writes besides the published flag. */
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
	'endedAt'
] as const;

/** What `subprocessors.update` names when it waits under review. */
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

/** The call with what it leaves out as the row has it, so an omission is no change. */
const completed = <I extends { domain?: string | null }>(
	input: I,
	current: { domain: string | null }
) => ({ ...input, domain: input.domain === undefined ? current.domain : input.domain });

export const updateSubprocessorOp = defineOperation({
	name: 'subprocessors.update',
	title: 'Update subprocessor',
	summary:
		"Change a subprocessor's slug, name, legal entity, country, region, published flag, website domain (a hostname such as acme.example, null for none; left out, it is unchanged), hosting provider and DPA URL (null for none), and the dates it started and ended (YYYY-MM-DD, null for none). The order is subprocessors.reorder's. Publishing, withdrawing, and setting, changing or clearing the end date of a published subprocessor each wait for your person and must be the only change. When an admin has put subprocessors under review, any change to a published one waits.",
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
		// Added after this operation was released, so a client that does not know
		// it leaves it out, and its whole-record update must not clear it.
		domain: domainField.optional(),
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
				domain: subprocessor.domain,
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
	// Publishing or withdrawing is a person's decision (spec §Agent modes), and
	// so is the end date of a published subprocessor: the portal lists one whose
	// end date has passed under the former subprocessors
	// (`listPublicSubprocessors`), so setting, moving or clearing it moves the
	// entry between the two lists as the flag does. Either must be the only
	// change, as in `controls.update`.
	agent: (input, current) => {
		if (!current) return 'allowed';
		const publishing = input.published !== current.published;
		const ending = current.published && input.endedAt !== current.endedAt;
		if (!publishing && !ending) return 'allowed';
		const others = UPDATE_COMPARED.filter((key) => publishing || key !== 'endedAt');
		const next = completed(input, current);
		if (others.some((key) => next[key] !== current[key])) {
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
		when: (input, current) =>
			!!current?.published && changesOf(completed(input, current), current, REVIEWED).length > 0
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
				changesOf(completed(input, current), current, REVIEWED, [], locale),
				locale
			);
		}
		return input.endedAt
			? m.pending_subprocessor_end({ item, date: input.endedAt }, { locale })
			: m.pending_subprocessor_reopen({ item }, { locale });
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
		const meta = {
			slug: input.slug,
			name: input.name,
			legalEntity: input.legalEntity,
			country: input.country,
			region: input.region,
			domain: completed(input, row).domain,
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
	summary: `Write a subprocessor's purpose and data categories (both required) per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put subprocessors under review, a change to a published one waits for your person.`,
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
		await updateSubprocessor(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('subprocessor'),
			...audited(ctx, input.id),
			meta: { name: await nameOf(ctx.db, input.id), locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

/** A logo's bytes as base64, at most `VENDOR_LOGO_MAX_BYTES` once decoded. */
const LOGO_BASE64_MAX = Math.ceil(VENDOR_LOGO_MAX_BYTES / 3) * 4;

export const setSubprocessorLogoOp = defineOperation({
	name: 'subprocessors.set_logo',
	title: 'Set subprocessor logo',
	summary: `Set a subprocessor's logo, or remove it with logo null. Send the image as base64 in logo.contentBase64: PNG, WebP, ICO or JPEG (no SVG), at most ${VENDOR_LOGO_MAX_BYTES / 1024} KB; its type is read from the bytes. The portal and the console show it from this server. When an admin has put subprocessors under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	// A logo is shown as the subprocessor's text is, so it follows the same
	// rule: the agent's to set, and waiting only under review.
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		logo: z
			.object({
				contentBase64: z.base64().max(LOGO_BASE64_MAX),
				// Whether a person chose the file or the console fetched it from the
				// vendor's website; only the console fetches (spec "Subprocessor logos"),
				// so from anyone else it is stored as uploaded whatever it says.
				source: z.enum(['uploaded', 'fetched']).default('uploaded')
			})
			.nullable()
	}),
	output: subprocessorAdmin,
	current: async (ctx, input) => {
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
	// Removing a logo that is not there changes nothing, so nothing waits for it.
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
			await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
			const [row] = await ctx.db
				.select({ key: subprocessor.logoStorageKey })
				.from(subprocessor)
				.where(eq(subprocessor.id, input.id));
			if (!row) throw new OpError('not_found');
			// Removing a logo that is not there changes nothing: no new version,
			// and no event.
			if (!row.key) return adminShape(ctx.db, input.id);
			await setSubprocessorLogo(ctx.db, input.id, null);
			ctx.discard([row.key]);
			await recordEvent(ctx.db, {
				action: 'subprocessor.logo_removed',
				...audited(ctx, input.id),
				meta: { name: await nameOf(ctx.db, input.id), ...ctx.confirmation }
			});
			return adminShape(ctx.db, input.id);
		}

		const fromConsole = ctx.actor.kind === 'staff' && ctx.actor.via.kind === 'console';
		const source = fromConsole ? input.logo.source : 'uploaded';
		const bytes = new Uint8Array(Buffer.from(input.logo.contentBase64, 'base64'));
		// The stored type comes from the bytes, never from a declared one: it is
		// served verbatim under `nosniff`.
		const contentType = sniffVendorLogoType(bytes);
		if (bytes.length === 0 || bytes.length > VENDOR_LOGO_MAX_BYTES || !contentType) {
			throw new OpError('invalid', {
				field: 'logo',
				detail:
					bytes.length > VENDOR_LOGO_MAX_BYTES
						? `larger than ${VENDOR_LOGO_MAX_BYTES} bytes`
						: 'not a PNG, WebP, ICO or JPEG image'
			});
		}
		// Before anything is stored, and without a lock: a subprocessor that is
		// not there must not leave an object behind for nothing to name.
		if (!(await nameOf(ctx.db, input.id))) throw new OpError('not_found');

		const storage = getStorage();
		const stored = await storage.put(newStorageKey(), bytes);
		try {
			await lockCurrent(ctx.db, subprocessor, input.id, input.expectedUpdatedAt);
			const changed = await setSubprocessorLogo(ctx.db, input.id, {
				storageKey: stored.key,
				contentType,
				sha256: stored.sha256,
				source
			});
			if (!changed) throw new OpError('not_found');
			if (changed.replaced) ctx.discard([changed.replaced]);
			await recordEvent(ctx.db, {
				action: 'subprocessor.logo_set',
				...audited(ctx, input.id),
				meta: {
					name: await nameOf(ctx.db, input.id),
					contentType,
					sha256: stored.sha256,
					source,
					...ctx.confirmation
				}
			});
			return adminShape(ctx.db, input.id);
		} catch (cause) {
			// The row and its event roll back with the transaction; the object is
			// outside it. A failure after this returns (a later step of the same
			// save, or the commit) leaves it unnamed all the same, and the
			// storage sweep collects it once it is a day old.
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
	// Deleting a published subprocessor takes it off the portal: a change of
	// what visitors see, which is the person's to confirm, as a withdrawal is.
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
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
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
		// Read before the row goes: the event names what was deleted, as it read.
		const [row] = await ctx.db
			.select({ name: subprocessor.name, logo: subprocessor.logoStorageKey })
			.from(subprocessor)
			.where(eq(subprocessor.id, input.id));
		const name = row?.name ?? null;
		if (!(await deleteSubprocessor(ctx.db, input.id))) throw new OpError('not_found');
		// Its logo goes once the delete has committed, never before.
		if (row?.logo) ctx.discard([row.logo]);
		await recordEvent(ctx.db, {
			action: 'subprocessor.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const EVERY_SUBPROCESSOR = 'ids must name every subprocessor, each once';

/**
 * Every subprocessor, locked, in the order the console and the portal show
 * (position, then name).
 *
 * Subprocessors have no parent row whose lock could stand for the list, so the
 * reorder locks every row, in id order, which no write changes: two reorders
 * then queue on the same first row rather than each holding a row the other
 * waits for, and every other write to a subprocessor holds one row at most, so
 * nothing can close a cycle with it (`certifications.reorder` says the same).
 * A subprocessor created meanwhile is not named, and the console's next
 * reorder is refused as a precondition until the list is read again.
 */
async function lockedOrder(db: Db) {
	await db
		.select({ id: subprocessor.id })
		.from(subprocessor)
		.orderBy(asc(subprocessor.id))
		.for('update');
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
	// Order changes no subprocessor's text or visibility, so it is the agent's
	// to set; only under review does moving a published one wait.
	agent: 'allowed',
	input: z.object({
		ids: orderListField,
		// The order the caller last read, as `expectedUpdatedAt` is a row's
		// version. The console posts the order its list loaded, and a pending
		// reorder carries the one it was described from; optional for a caller
		// that means to set the order whatever it now is.
		expectedOrder: orderListField.optional()
	}),
	output: z.array(subprocessorAdmin),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx) => {
		const rows = await lockedOrder(ctx.db);
		return {
			order: rows.map((row) => row.id),
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			labels: new Map(rows.map((row) => [row.id, quoted(row.name, row.slug)]))
		};
	},
	// A list that does not name every subprocessor is refused by `run`, not
	// queued for a person to confirm something that cannot apply.
	review: {
		type: 'subprocessors',
		when: (input, current) =>
			!!current &&
			sameMembers(input.ids, current.order) &&
			input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id)
	},
	// `pin` has refused any id the list does not hold, so every one has a name.
	describe: (input, current, locale) =>
		m.pending_reorder_subprocessors(
			{ list: listed(input.ids, current?.labels, locale) },
			{ locale }
		),
	// A waiting reorder is pinned to the order it was described from, so
	// confirming it after somebody reordered the list fails rather than undoing
	// their order. An order the agent sent must be that one: a stale one is a
	// conflict at once, not a request that fails later (as `pinUpdatedAt`).
	pin: (input, current) => {
		if (!current) return input;
		if (input.expectedOrder && !sameOrder(input.expectedOrder, current.order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, current.order, 'ids', EVERY_SUBPROCESSOR);
		return { ...input, expectedOrder: current.order };
	},
	run: async (ctx, input) => {
		const order = (await lockedOrder(ctx.db)).map((row) => row.id);
		if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, order, 'ids', EVERY_SUBPROCESSOR);
		// The order that stands: nothing is written, and above all no event.
		if (!sameOrder(input.ids, order)) {
			await reorderSubprocessors(ctx.db, input.ids);
			// About the list, not one subprocessor: no subject id, and no name.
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

export const SUBPROCESSOR_OPERATIONS = [
	listSubprocessors,
	getSubprocessor,
	createSubprocessorOp,
	updateSubprocessorOp,
	reorderSubprocessorsOp,
	setSubprocessorTranslations,
	setSubprocessorLogoOp,
	deleteSubprocessorOp
];
