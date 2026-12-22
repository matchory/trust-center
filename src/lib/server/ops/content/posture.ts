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
	NOT_REMOVABLE,
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	named,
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
	listed
} from './shared';

/**
 * The posture statements editor's actions as operations (operations spec
 * §Operations), one to one with `admin/posture/*`, so their audit events are
 * the console's events. Every content section is open to approvers, so every
 * operation here needs `approver`.
 */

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

/** A posture statement's label per locale: the name a person reads it by. */
const labelsOf = (db: Db, id: string) =>
	namesOf(db, postureStatementTranslation.statementId, postureStatementTranslation.label, id);

const TRANSLATED = {
	table: postureStatement,
	owner: postureStatementTranslation.statementId,
	required: ['label', 'statement']
} as const;

/** What `posture.update` names when it waits under review; the flag has its own rule. */
const REVIEWED = {
	slug: m.pending_field_slug,
	status: m.pending_field_status,
	linkKind: m.pending_field_link_kind,
	linkDocumentId: m.pending_field_link_document,
	linkSection: m.pending_field_link_section,
	linkUrl: m.pending_field_link_url
} as const;

/** The console's words for the values of the fields above. */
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

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'posture_statement',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

// The prefix test is the database's own (`link_url LIKE 'https://%'`): `URL`
// alone accepts `HTTPS://…` and `https:example.com`, which the constraint then
// refuses as a 500 instead of a message beside the field.
const isHttpsUrl = (raw: string) => {
	if (!raw.startsWith('https://')) return false;
	try {
		return new URL(raw).protocol === 'https:';
	} catch {
		return false;
	}
};

/**
 * Every statement, locked, in the order the console and the home page show
 * (position, then slug).
 *
 * Statements have no parent row whose lock could stand for the list, so every
 * write that changes what the home page shows (a reorder, a publish counting
 * its places, a withdrawal and a delete, which date the statements that stay)
 * locks every row. It takes them in id order, which no write changes: two
 * such writes queue on the same first row, every other posture write holds
 * one row at most, and a document's delete takes the statements linking it in
 * the same order (`lockDocumentForDelete`), so nothing can close a cycle with
 * them. What row locks cannot hold back is a statement created meanwhile: created
 * unpublished, it takes no place, and a reorder that does not name it is
 * refused as a precondition until the list is read again.
 */
async function lockedOrder(db: Db) {
	await db
		.select({ id: postureStatement.id })
		.from(postureStatement)
		.orderBy(asc(postureStatement.id))
		.for('update');
	return db
		.select({
			id: postureStatement.id,
			slug: postureStatement.slug,
			published: postureStatement.published
		})
		.from(postureStatement)
		.orderBy(asc(postureStatement.position), asc(postureStatement.slug));
}

/** Each statement as a pending action's sentence names it, in one read. */
async function labelled<R extends { id: string; slug: string }>(db: Db, rows: R[], locale: string) {
	const translations = await db
		.select({
			id: postureStatementTranslation.statementId,
			locale: postureStatementTranslation.locale,
			label: postureStatementTranslation.label
		})
		.from(postureStatementTranslation);
	const labels = (id: string) =>
		Object.fromEntries(
			translations.filter((row) => row.id === id).map((row) => [row.locale, row.label])
		);
	return new Map(rows.map((row) => [row.id, named(labels(row.id), locale, row.slug)]));
}

/** The published statements, which are the home page's, in its order. */
const shownOf = (rows: { id: string; published: boolean }[]) =>
	rows.filter((row) => row.published).map((row) => row.id);

const EVERY_STATEMENT = 'shown and hidden must name every posture statement, each once';

/**
 * Whether a save publishes or withdraws: read before any lock, to decide
 * which locks to take. A write that changes what the home page shows counts
 * its places or dates the statements on it (`stampHome`), so it takes every
 * row, in id order, before its own; any other write holds its own row only.
 * Taking its own row first and then the shown ones, in whatever order an
 * UPDATE meets them, deadlocks against a reorder or a second withdrawal.
 */
async function flipsHome(db: Db, input: { id: string; published: boolean }) {
	const [row] = await db
		.select({ published: postureStatement.published })
		.from(postureStatement)
		.where(eq(postureStatement.id, input.id));
	return !!row && row.published !== input.published;
}

/**
 * Refused before anything is written: the home page shows six, and a seventh
 * would be a place nobody sees.
 */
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
	// A new statement is never public (the console's create form has no
	// published flag), so creating one needs nobody's confirmation.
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
		// Exactly the field the kind names is filled in. Mirrors
		// `posture_statement_link_consistency_check`, so a bad submission is a
		// message beside a field rather than a 500. The console's `read` blanks
		// the two the kind does not name, so a stale value left in a hidden
		// control is not an error there; an agent that sends one is refused.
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
		// A publish counts the home page's places and a withdrawal dates the
		// statements that stay, so either reads them under the locks `run` then
		// holds in the same transaction (see `flipsHome`). Any other edit locks
		// its own row only.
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
		// A publish that cannot apply is refused now, not queued for a person
		// to confirm something that would then fail.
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
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		// A publish or withdrawal takes every row first, in id order, then this
		// one (already held; see `flipsHome`). Any other save locks this row alone.
		const lockedAll = await flipsHome(ctx.db, input);
		const order = lockedAll ? await lockedOrder(ctx.db) : [];
		const row = await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		const publishing = input.published && !row.published;
		// Read unlocked, the flag matched; locked, it does not. Somebody's
		// publish or withdrawal moved the version in between, so the caller's
		// is stale, and no lock is taken out of order to find out more.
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
		// A withdrawal changes the home page, yet the withdrawn row no longer
		// counts towards its date: the statements that stay are dated instead.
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
	summary: `Write a posture statement's label and statement (both required) per locale. A locale left out is unchanged. ${NOT_REMOVABLE} When an admin has put posture statements under review, a change to a published one waits for your person.`,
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
	// Deleting a published statement takes it off the portal: a change of what
	// visitors see, which is the person's to confirm, as a withdrawal is.
	current: async (ctx, input) => {
		// Every row, in id order, as every write that can change the home page
		// takes them (see `flipsHome`); this one is among them. The runner
		// decides the mode from this in the delete's own transaction, so a
		// publish cannot slip in between.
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
	// Only a published statement waits, and `current` read it, so it has a name.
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
		// Every row first, in id order: a published statement's delete dates the
		// home page, and taking this row before the rest could deadlock against
		// a reorder. A delete is rare enough to pay for it every time.
		const rows = await lockedOrder(ctx.db);
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		}
		const wasShown = rows.some((row) => row.id === input.id && row.published);
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await labelsOf(ctx.db, input.id));
		if (!(await deletePosture(ctx.db, input.id))) throw new OpError('not_found');
		// As a withdrawal: the home page changed, and the statements that stay are dated.
		if (wasShown) await stampHome(ctx.db);
		await recordEvent(ctx.db, {
			action: 'posture.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

/** One list per section, as `posture.reorder` takes it and `expectedOrder` carries it. */
const sectionsInput = z.object({
	shown: z.array(z.string().uuid()).max(MAX_PUBLIC_POSTURE_STATEMENTS),
	hidden: orderListField
});

export const reorderPostureOp = defineOperation({
	name: 'posture.reorder',
	title: 'Arrange posture statements',
	summary: `Decide what the portal's home page shows: shown is the statements on it, in their order (at most ${MAX_PUBLIC_POSTURE_STATEMENTS}), hidden is every other statement, in the order the console lists them. Together they name every statement, each once. A statement moved into shown is published, one moved out is withdrawn. expectedOrder, if sent, is the shown and hidden you last read, and a call made after either changed is a conflict. Any change to what the home page shows or its order waits for your person; reordering only the hidden ones does not.`,
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: sectionsInput.extend({
		// The order the caller last read, as `expectedUpdatedAt` is a row's
		// version. The console posts the order its list loaded, and a pending
		// reorder carries the one it was described from; optional for a caller
		// that means to set the order whatever it now is.
		expectedOrder: sectionsInput.optional()
	}),
	output: z.array(postureAdmin),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx) => {
		const rows = await lockedOrder(ctx.db);
		return { rows, labels: await labelled(ctx.db, rows, ctx.locale) };
	},
	// The home page's list as a whole: what it shows and in which order are
	// one change a person decides, as publishing one statement is. Only the
	// order of the statements it does not show is the agent's.
	agent: (input, current) =>
		current && !sameOrder(input.shown, shownOf(current.rows)) ? 'confirm' : 'allowed',
	// The whole call in one sentence: the home page as it will read, what that
	// publishes and withdraws, and the order of the rest. A change that waits is
	// the only change in its call (CLAUDE.md), and this is one change, the
	// arrangement, said whole: the person confirms exactly the lists the call
	// writes, with nothing of it left out of the sentence.
	describe: (input, current, locale) => {
		// `pin` has refused any id the table does not hold, so every one has a name.
		const list = (ids: readonly string[]) => listed(ids, current?.labels, locale);
		const before = new Set(current ? shownOf(current.rows) : []);
		const published = input.shown.filter((id) => !before.has(id));
		const withdrawn = input.hidden.filter((id) => before.has(id));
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
	// A waiting arrangement is pinned to the one it was described from, so
	// confirming it after somebody rearranged the list fails rather than
	// undoing their order. An order the agent sent must be that one: a stale
	// one is a conflict at once, not a request that fails later.
	pin: (input, current) => {
		if (!current) return input;
		const read = sectionsOf(current.rows);
		if (input.expectedOrder && !sameSections(input.expectedOrder, read)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(
			[...input.shown, ...input.hidden],
			[...read.shown, ...read.hidden],
			'shown',
			EVERY_STATEMENT
		);
		return { ...input, expectedOrder: read };
	},
	run: async (ctx, input) => {
		const rows = await lockedOrder(ctx.db);
		const read = sectionsOf(rows);
		if (input.expectedOrder && !sameSections(input.expectedOrder, read)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(
			[...input.shown, ...input.hidden],
			[...read.shown, ...read.hidden],
			'shown',
			EVERY_STATEMENT
		);
		// The order that stands: nothing is written, and above all no event.
		if (!sameSections(input, read)) {
			const before = new Set(read.shown);
			const published = input.shown.filter((id) => !before.has(id));
			const withdrawn = input.hidden.filter((id) => before.has(id));
			await reorderPosture(
				ctx.db,
				input.shown,
				input.hidden,
				new Set([...published, ...withdrawn]),
				!sameOrder(input.shown, read.shown)
			);

			// Each statement whose flag moved gets the event its own publish or
			// withdrawal has always written, so its history says so; the
			// arrangement itself is about the list, with no subject id.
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

/** The two sections as the rows stand: published ones are the home page's. */
const sectionsOf = (rows: { id: string; published: boolean }[]) => ({
	shown: shownOf(rows),
	hidden: rows.filter((row) => !row.published).map((row) => row.id)
});

const sameSections = (
	a: { shown: readonly string[]; hidden: readonly string[] },
	b: { shown: readonly string[]; hidden: readonly string[] }
) => sameOrder(a.shown, b.shown) && sameOrder(a.hidden, b.hidden);

export const POSTURE_OPERATIONS = [
	listPosture,
	getPosture,
	createPostureOp,
	updatePostureOp,
	reorderPostureOp,
	setPostureTranslations,
	deletePostureOp
];
