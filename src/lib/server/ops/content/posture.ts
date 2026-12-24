import { m } from '#lib/paraglide/messages.js';
import type { Word } from '../sentences';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
	MAX_PUBLIC_POSTURE_STATEMENTS,
	PORTAL_SECTION_KEYS,
	POSTURE_LINK_KINDS,
	POSTURE_STATUSES
} from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createPosture,
	deletePosture,
	getPostureForAdmin,
	listPostureForAdmin,
	reorderPosture,
	setPostureTranslation,
	stampHome,
	updatePosture
} from '../../content/posture';
import type { Db } from '../../db';
import { postureStatement, postureStatementTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	notRemovable,
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	named,
	namedRows,
	namesFromInput,
	namesOf,
	optionalText,
	orderListField,
	pinUpdatedAt,
	publishOnly,
	readTranslationChange,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	requireEvery,
	sameOrder,
	translationsInput,
	URL_MAX,
	withIsoUpdatedAt,
	listed,
	requireVersions,
	versionsField,
	versionsOf
} from './shared';
import { deleteTranslationOperation, removalSummary } from './translation-removal';

const postureAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	status: z.enum(POSTURE_STATUSES),
	linkKind: z.enum(POSTURE_LINK_KINDS),
	linkDocumentId: z.string().nullable(),
	linkSection: z.enum(PORTAL_SECTION_KEYS).nullable(),
	linkUrl: z.string().nullable(),
	published: z.boolean(),
	position: z.number(),
	translations: z.array(z.object({ locale: z.string(), label: z.string(), statement: z.string() })),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

async function adminShape(db: Db, id: string) {
	const row = await getPostureForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withIsoUpdatedAt(row);
}

const labelsOf = (db: Db, id: string) =>
	namesOf(db, postureStatementTranslation.statementId, postureStatementTranslation.label, id);

const TRANSLATED = {
	table: postureStatement,
	owner: postureStatementTranslation.statementId,
	required: ['label', 'statement']
} as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	status: m.pending_field_status,
	linkKind: m.pending_field_link_kind,
	linkDocumentId: m.pending_field_link_document,
	linkSection: m.pending_field_link_section,
	linkUrl: m.pending_field_link_url
} as const;

const VALUE_WORDS = {
	status: {
		none: m.admin_posture_status_none,
		current: m.admin_posture_status_current,
		on_request: m.admin_posture_status_on_request
	},
	linkKind: {
		none: m.admin_posture_link_none,
		document: m.admin_posture_link_document,
		section: m.admin_posture_link_section,
		url: m.admin_posture_link_url
	},
	linkSection: {
		documents: m.nav_documents,
		controls: m.portal_nav_controls,
		subprocessors: m.nav_subprocessors,
		faq: m.portal_nav_faq,
		updates: m.portal_nav_updates
	}
} satisfies Record<string, Record<string, Word>>;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setPostureTranslation(db, id, locale, {
			label: entry.label!,
			statement: entry.statement!
		});
	}
}

const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'posture_statement',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

// `URL` alone accepts `HTTPS://…` and `https:example.com`, which the database constraint refuses.
const isHttpsUrl = (raw: string) => {
	if (!raw.startsWith('https://')) return false;
	try {
		return new URL(raw).protocol === 'https:';
	} catch {
		return false;
	}
};

/**
 * Locks every row, in id order and before any single row. A document's delete locks its links in
 * the same order (`lockDocumentForDelete`): any other can deadlock.
 */
async function lockedOrder(db: Db) {
	await db
		.select({ id: postureStatement.id })
		.from(postureStatement)
		.orderBy(asc(postureStatement.id))
		.for('no key update');
	return db
		.select({
			id: postureStatement.id,
			slug: postureStatement.slug,
			published: postureStatement.published,
			updatedAt: postureStatement.updatedAt
		})
		.from(postureStatement)
		.orderBy(asc(postureStatement.position), asc(postureStatement.slug));
}

const shownOf = (rows: { id: string; published: boolean }[]) =>
	rows.filter((row) => row.published).map((row) => row.id);

const EVERY_STATEMENT = 'shown and hidden must name every posture statement, each once';

/** Read before any lock, to decide which to take: `lockedOrder` must precede the row's own. */
async function flipsHome(db: Db, input: { id: string; published: boolean }) {
	const [row] = await db
		.select({ published: postureStatement.published })
		.from(postureStatement)
		.where(eq(postureStatement.id, input.id));
	return !!row && row.published !== input.published;
}

function refuseSeventh(publishedOthers: number) {
	if (publishedOthers >= MAX_PUBLIC_POSTURE_STATEMENTS) {
		throw new OpError('precondition', {
			field: 'published',
			detail: `the home page shows ${MAX_PUBLIC_POSTURE_STATEMENTS} statements and all ${MAX_PUBLIC_POSTURE_STATEMENTS} places are taken; withdraw one first (posture.reorder does both in one call)`
		});
	}
}

export const listPosture = defineOperation({
	name: 'posture.list',
	title: 'List posture statements',
	summary: 'List every posture statement, published or not, with its translations.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(postureAdmin),
	run: async (ctx) => (await listPostureForAdmin(ctx.db)).map(withIsoUpdatedAt)
});

export const getPosture = defineOperation({
	name: 'posture.get',
	title: 'Get posture statement',
	summary: 'Read one posture statement, including the updatedAt an update must send back.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: postureAdmin,
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createPostureOp = defineOperation({
	name: 'posture.create',
	title: 'Create posture statement',
	summary:
		'Create an unpublished posture statement, with its label and statement per locale. Without a slug, one is made from the label in the default locale.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField.optional(), translations: translationsInput.optional() }),
	output: postureAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const labels = namesFromInput(values, 'label');
		const name = auditName(labels);
		const slug = await createSlug(ctx.db, postureStatement.slug, input.slug, name);
		const id = await createPosture(ctx.db, { slug });
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'posture.created',
			...audited(ctx, id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

export const updatePostureOp = defineOperation({
	name: 'posture.update',
	title: 'Update posture statement',
	summary:
		"Change a posture statement's slug, status, published flag and link. linkKind names the one link field that is set (linkDocumentId, linkSection or an https linkUrl); the other two must be null, and all three are null for none. Published means shown on the portal's home page, which has six places: publishing a seventh is refused, and a statement you publish is shown after the others. The order, and publishing or withdrawing several at once, is posture.reorder's. Publishing and withdrawing wait for your person and must be the only change. When an admin has put posture statements under review, any change to a published one waits.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: { posture_statement_link_document_id_document_id_fk: 'linkDocumentId' },
	input: z
		.object({
			id: z.string().uuid(),
			expectedUpdatedAt,
			slug: slugField,
			status: z.enum(POSTURE_STATUSES),
			linkKind: z.enum(POSTURE_LINK_KINDS),
			linkDocumentId: z.uuid().nullable(),
			linkSection: z.enum(PORTAL_SECTION_KEYS).nullable(),
			linkUrl: optionalText(URL_MAX),
			published: z.boolean()
		})
		// Mirrors `posture_statement_link_consistency_check`.
		.superRefine((data, ctx) => {
			const named = (field: 'linkDocumentId' | 'linkSection' | 'linkUrl', kind: string) => {
				if (data.linkKind !== kind && data[field] !== null) {
					ctx.addIssue({ code: 'custom', path: [field], message: 'must be null' });
				}
			};
			named('linkDocumentId', 'document');
			named('linkSection', 'section');
			named('linkUrl', 'url');

			if (data.linkKind === 'document' && data.linkDocumentId === null) {
				ctx.addIssue({ code: 'custom', path: ['linkDocumentId'], message: 'required' });
			}
			if (data.linkKind === 'section' && data.linkSection === null) {
				ctx.addIssue({ code: 'custom', path: ['linkSection'], message: 'required' });
			}
			if (data.linkKind === 'url' && !(data.linkUrl && isHttpsUrl(data.linkUrl))) {
				ctx.addIssue({ code: 'custom', path: ['linkUrl'], message: 'https url' });
			}
		}),
	output: postureAdmin,
	current: async (ctx, input) => {
		const order = (await flipsHome(ctx.db, input)) ? await lockedOrder(ctx.db) : [];
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				status: postureStatement.status,
				linkKind: postureStatement.linkKind,
				linkDocumentId: postureStatement.linkDocumentId,
				linkSection: postureStatement.linkSection,
				linkUrl: postureStatement.linkUrl,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id));
		if (!row) return null;
		return {
			...row,
			label: named(await labelsOf(ctx.db, input.id), ctx.locale, row.slug),
			publishedOthers: shownOf(order).filter((id) => id !== input.id).length
		};
	},
	agent: (input, current) => {
		const mode = publishOnly(input, current, {
			published: (row) => row.published,
			compare: ['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl'],
			field: 'published'
		});
		if (mode === 'confirm' && input.published) refuseSeventh(current!.publishedOthers);
		return mode;
	},
	review: {
		type: 'posture',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		if (!current || input.published !== current.published) {
			const item = m.pending_item_posture({ label }, { locale });
			return input.published
				? m.pending_posture_publish({ item }, { locale })
				: m.pending_posture_withdraw({ item }, { locale });
		}
		return reviewedChange(
			m.pending_item_posture_published({ label: current.label }, { locale }),
			changesOf(input, current, REVIEWED, ['linkDocumentId'], locale, VALUE_WORDS),
			locale
		);
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const lockedAll = await flipsHome(ctx.db, input);
		const order = lockedAll ? await lockedOrder(ctx.db) : [];
		const row = await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		const publishing = input.published && !row.published;
		// The flag moved between the unlocked read and the lock, so the caller's version is stale.
		// `lockedOrder` must not be taken now: it would be out of order.
		if (row.published !== input.published && !lockedAll) {
			throw new OpError('conflict', { field: 'expectedUpdatedAt', reason: 'stale' });
		}
		if (publishing) refuseSeventh(shownOf(order).length);
		const meta = {
			slug: input.slug,
			status: input.status,
			linkKind: input.linkKind,
			linkDocumentId: input.linkDocumentId,
			linkSection: input.linkSection,
			linkUrl: input.linkUrl,
			published: input.published
		};
		await updatePosture(ctx.db, input.id, { ...meta, last: publishing });
		// The withdrawn row no longer counts towards the portal's date, so those that stay are dated.
		if (row.published && !input.published) await stampHome(ctx.db);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('posture', meta, (data) => data.published),
			...audited(ctx, input.id),
			meta: {
				...meta,
				name: auditName(await labelsOf(ctx.db, input.id)),
				...ctx.confirmation
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const setPostureTranslations = defineOperation({
	name: 'posture.set_translations',
	title: 'Set posture statement translations',
	summary: `Write a posture statement's label and statement (both required) per locale. A locale left out is unchanged. ${notRemovable('posture')} When an admin has put posture statements under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: postureAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: named(await labelsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	review: { type: 'posture', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_posture_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeTranslations(ctx.db, input.id, values);
		await updatePosture(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('posture'),
			...audited(ctx, input.id),
			meta: { name: auditName(await labelsOf(ctx.db, input.id)), locales: [...values.keys()] }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deletePostureOp = defineOperation({
	name: 'posture.delete',
	title: 'Delete posture statement',
	summary:
		'Delete a posture statement and its translations. Deleting a published one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	current: async (ctx, input) => {
		await lockedOrder(ctx.db);
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id));
		if (!row) return null;
		return { ...row, label: named(await labelsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (_input, current, locale) =>
		m.pending_delete(
			{
				item: m.pending_item_posture_published(
					{ label: current?.label ?? m.pending_gone({}, { locale }) },
					{ locale }
				)
			},
			{ locale }
		),
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		const rows = await lockedOrder(ctx.db);
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		}
		const wasShown = rows.some((row) => row.id === input.id && row.published);
		const name = auditName(await labelsOf(ctx.db, input.id));
		if (!(await deletePosture(ctx.db, input.id))) throw new OpError('not_found');
		if (wasShown) await stampHome(ctx.db);
		await recordEvent(ctx.db, {
			action: 'posture.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const sectionsInput = z.object({
	shown: z.array(z.string().uuid()).max(MAX_PUBLIC_POSTURE_STATEMENTS),
	hidden: orderListField
});

interface Sections {
	shown: readonly string[];
	hidden: readonly string[];
}

interface Arrangement extends Sections {
	expectedOrder?: Sections;
	expectedVersions?: readonly { id: string; updatedAt: string }[];
}

const sectionsOf = (rows: { id: string; published: boolean }[]) => ({
	shown: shownOf(rows),
	hidden: rows.filter((row) => !row.published).map((row) => row.id)
});

const sameSections = (a: Sections, b: Sections) =>
	sameOrder(a.shown, b.shown) && sameOrder(a.hidden, b.hidden);

const flips = (input: Sections, shownBefore: readonly string[]) => ({
	published: input.shown.filter((id) => !shownBefore.includes(id)),
	withdrawn: input.hidden.filter((id) => shownBefore.includes(id))
});

function requireArrangement(input: Arrangement, rows: Awaited<ReturnType<typeof lockedOrder>>) {
	const read = sectionsOf(rows);
	if (input.expectedOrder && !sameSections(input.expectedOrder, read)) {
		throw new OpError('conflict', { field: 'expectedOrder' });
	}
	requireVersions(input.expectedVersions, rows);
	requireEvery(
		[...input.shown, ...input.hidden],
		[...read.shown, ...read.hidden],
		'shown',
		EVERY_STATEMENT
	);
	return read;
}

export const reorderPostureOp = defineOperation({
	name: 'posture.reorder',
	title: 'Arrange posture statements',
	summary: `Decide what the portal's home page shows: shown is the statements on it, in their order (at most ${MAX_PUBLIC_POSTURE_STATEMENTS}), hidden is every other statement, in the order the console lists them. Together they name every statement, each once. A statement moved into shown is published, one moved out is withdrawn. expectedOrder, if sent, is the shown and hidden you last read, and a call made after either changed is a conflict; expectedVersions, if sent, does the same for the updatedAt you last read of the statements it names. Any change to what the home page shows or its order waits for your person; reordering only the hidden ones does not.`,
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: sectionsInput.extend({
		// Without the limit of six: more may be published, and this is how one is taken out.
		expectedOrder: z.object({ shown: orderListField, hidden: orderListField }).optional(),
		expectedVersions: versionsField(MAX_PUBLIC_POSTURE_STATEMENTS)
	}),
	output: z.array(postureAdmin),
	current: async (ctx) => {
		const rows = await lockedOrder(ctx.db);
		return {
			rows,
			labels: await namedRows(
				ctx.db,
				postureStatementTranslation.statementId,
				postureStatementTranslation.label,
				rows,
				ctx.locale
			)
		};
	},
	agent: (input, current) =>
		current && !sameOrder(input.shown, shownOf(current.rows)) ? 'confirm' : 'allowed',
	describe: (input, current, locale) => {
		const list = (ids: readonly string[]) => listed(ids, current?.labels, locale);
		const { published, withdrawn } = flips(input, current ? shownOf(current.rows) : []);
		return [
			input.shown.length > 0
				? m.pending_posture_order({ list: list(input.shown) }, { locale })
				: m.pending_posture_nothing({}, { locale }),
			published.length > 0
				? m.pending_posture_publishes({ list: list(published) }, { locale })
				: null,
			withdrawn.length > 0
				? m.pending_posture_withdraws({ list: list(withdrawn) }, { locale })
				: null,
			input.hidden.length > 0
				? m.pending_posture_hidden({ list: list(input.hidden) }, { locale })
				: null
		]
			.filter(Boolean)
			.join('; ');
	},
	pin: (input, current) => {
		if (!current) return input;
		const expectedOrder = requireArrangement(input, current.rows);
		const { published } = flips(input, expectedOrder.shown);
		const expectedVersions = versionsOf(current.rows.filter((row) => published.includes(row.id)));
		return { ...input, expectedOrder, expectedVersions };
	},
	run: async (ctx, input) => {
		const rows = await lockedOrder(ctx.db);
		const read = requireArrangement(input, rows);
		if (!sameSections(input, read)) {
			const { published, withdrawn } = flips(input, read.shown);
			await reorderPosture(ctx.db, [...input.shown, ...input.hidden], { published, withdrawn });
			if (!sameOrder(input.shown, read.shown)) await stampHome(ctx.db);

			const slugs = new Map(rows.map((row) => [row.id, row.slug]));
			for (const id of [...published, ...withdrawn]) {
				const isPublished = published.includes(id);
				await recordEvent(ctx.db, {
					action: isPublished ? 'posture.published' : 'posture.updated',
					...audited(ctx, id),
					meta: {
						slug: slugs.get(id),
						published: isPublished,
						name: auditName(await labelsOf(ctx.db, id)),
						...ctx.confirmation
					}
				});
			}
			await recordEvent(ctx.db, {
				action: 'posture.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'posture_statement',
				ip: ctx.ip,
				ua: ctx.ua,
				meta: { shown: input.shown, hidden: input.hidden, ...ctx.confirmation }
			});
		}
		return (await listPostureForAdmin(ctx.db)).map(withIsoUpdatedAt);
	}
});

export const deletePostureTranslationOp = deleteTranslationOperation({
	name: 'posture.delete_translation',
	title: 'Remove posture statement translation',
	summary: removalSummary(
		"a posture statement's label and statement",
		'On a published statement it'
	),
	role: 'approver',
	table: postureStatement,
	owner: postureStatementTranslation.statementId,
	action: 'posture',
	subjectType: 'posture_statement',
	output: postureAdmin,
	published: (_ctx, row) => row.published,
	label: async (ctx, row) => named(await labelsOf(ctx.db, row.id), ctx.locale, row.slug),
	item: m.pending_item_posture_published,
	auditName: async (db, id) => auditName(await labelsOf(db, id)),
	touch: (db, id) => updatePosture(db, id, {}),
	shape: (ctx, id) => adminShape(ctx.db, id)
});

export const POSTURE_OPERATIONS = [
	listPosture,
	getPosture,
	createPostureOp,
	updatePostureOp,
	reorderPostureOp,
	setPostureTranslations,
	deletePostureTranslationOp,
	deletePostureOp
];
