import { m } from '#lib/paraglide/messages.js';
import { asc, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
	changeGroupMembers,
	createGroup,
	deleteGroup,
	getGroup,
	groupGrantCounts,
	listGroups,
	lockGroupForDelete,
	reorderGroups,
	setGroupAgreement,
	setGroupTranslation,
	touchGroup,
	type AdminGroupDetail,
	type AdminGroupRow
} from '../../access/groups';
import { ScopeGroupInUse } from '../../access/scope';
import { languageName } from '../../../i18n/locale';
import { recordEvent } from '../../audit';
import { auditName } from '../../audit/naming';
import { getConfig } from '../../config';
import { isGated } from '../../content/documents';
import type { Db } from '../../db';
import {
	accessGroup,
	accessGroupTranslation,
	document,
	documentTranslation
} from '../../db/schema';
import { slugField } from '../../slug';
import {
	createSlug,
	expectedUpdatedAt,
	lockCurrent,
	named,
	namesFromInput,
	notRemovable,
	ORDER_LIST_MAX,
	orderInput,
	orderListField,
	pinUpdatedAt,
	quoted,
	readTranslationChange,
	readTranslationInput,
	requireVersions,
	rowNames,
	sameText,
	translationsInput,
	versionsField,
	versionsOf
} from '../content/shared';
import { deleteTranslationOperation } from '../content/translation-removal';
import { setTranslationsOperation, translated } from '../content/translation-write';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import type { Locale } from '../sentences';
import { agreementWords, groupWords, withAgreement } from './group-words';

const groupRow = z.object({
	id: z.string(),
	slug: z.string(),
	names: z.record(z.string(), z.string()),
	documentCount: z.number()
});

const groupDetail = groupRow.extend({
	position: z.number(),
	agreementId: z.string().nullable(),
	updatedAt: z.string(),
	descriptions: z.record(z.string(), z.string()),
	documentIds: z.array(z.string())
});

const toShape = ({ ndaTemplateId, updatedAt, ...row }: AdminGroupDetail) => ({
	...row,
	agreementId: ndaTemplateId,
	updatedAt: updatedAt.toISOString()
});

async function detail(db: Db, id: string) {
	const row = await getGroup(db, id);
	if (!row) throw new OpError('not_found');
	return toShape(row);
}

const byId = z.object({ id: z.string().uuid() });
const byVersion = byId.extend({ expectedUpdatedAt });

const act = (ctx: OpContext) => ({ actor: actorToAudit(ctx.actor), ip: ctx.ip, ua: ctx.ua });

const audited = (ctx: OpContext, id: string) => ({
	...act(ctx),
	subjectType: 'access_group',
	subjectId: id
});

/** A document's own save holds the document and then refers to the group. */
const lockGroup = (db: Db, input: { id: string; expectedUpdatedAt: string }) =>
	lockCurrent(db, accessGroup, input.id, input.expectedUpdatedAt, 'no key update');

const toList = ({ id, slug, names, documentCount }: AdminGroupRow) => ({
	id,
	slug,
	names,
	documentCount
});

const wordsOf = async (db: Db, id: string) => (await groupWords(db, [id]))[0]!;

export const listAccessGroups = defineOperation({
	name: 'access_groups.list',
	title: 'List document groups',
	summary:
		'List every document group: a named set of documents that a grant of access can cover as a whole, those that join later included. Each with its id, slug, names and how many documents it holds; access_groups.get has the rest.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(groupRow),
	run: async (ctx) => (await listGroups(ctx.db)).map(toList)
});

export const getAccessGroup = defineOperation({
	name: 'access_groups.get',
	title: 'Get document group',
	summary:
		'Read one document group with its names and descriptions per locale, its agreement and the ids of its documents, including the updatedAt a change must send back.',
	role: 'admin',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: groupDetail,
	run: async (ctx, input) => detail(ctx.db, input.id)
});

const TEXTS = translated({
	table: accessGroup,
	lock: 'no key update',
	owner: accessGroupTranslation.groupId,
	required: ['name'],
	optional: ['description'],
	role: 'admin',
	action: 'access_group',
	subjectType: 'access_group',
	output: groupDetail,
	published: () => true,
	label: (ctx, row) => row.slug,
	item: m.pending_item_access_group,
	auditName: async (db, id) => auditName((await getGroup(db, id))!.names),
	touch: touchGroup,
	shape: (ctx, id) => detail(ctx.db, id)
});

export const createAccessGroup = defineOperation({
	name: 'access_groups.create',
	title: 'Create document group',
	summary:
		'Create an empty document group without an agreement, after every other. A name in the default locale is required; a description needs a name. Without a slug, one is made from the name in the default locale.',
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField.optional(), translations: translationsInput }),
	output: groupDetail,
	run: async (ctx, input) => {
		const { defaultLocale } = getConfig();
		const values = readTranslationInput(input.translations, TEXTS);
		if (!values.has(defaultLocale)) {
			throw new OpError('invalid', {
				field: 'name',
				locale: defaultLocale,
				detail: 'a name in the default locale is required'
			});
		}
		const name = auditName(namesFromInput(values, 'name'));
		const id = await createGroup(
			ctx.db,
			{
				slug: await createSlug(ctx.db, accessGroup.slug, input.slug, name),
				texts: new Map(
					[...values].map(([locale, text]) => [
						locale,
						{ name: text.name!, description: text.description ?? null }
					])
				)
			},
			act(ctx)
		);
		return detail(ctx.db, id);
	}
});

export const updateAccessGroup = defineOperation({
	name: 'access_groups.update',
	title: 'Update document group',
	summary:
		"Set the agreement that has to be signed before any document of the group opens, null for none beyond what a document's own tier asks for. It waits for your person to confirm it, unless the group has that agreement already, which changes nothing. Names and descriptions are access_groups.set_translations', the documents access_groups.change_documents'.",
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	foreignKeyFields: { access_group_nda_template_id_nda_template_id_fk: 'agreementId' },
	input: byVersion.extend({ agreementId: z.string().uuid().nullable() }),
	output: groupDetail,
	current: async (ctx, input) => {
		const row = await lockGroup(ctx.db, input);
		const to = await agreementWords(ctx.db, input.agreementId);
		if (!to) {
			throw new OpError('invalid', { field: 'agreementId', detail: 'no such agreement' });
		}
		return {
			updatedAt: row.updatedAt,
			agreementId: row.ndaTemplateId,
			group: await wordsOf(ctx.db, row.id),
			to
		};
	},
	agent: (input, current) => (input.agreementId === current.agreementId ? 'allowed' : 'confirm'),
	describe: (_input, { group, to }, locale) =>
		m.pending_access_group_agreement(
			{ label: group.label(locale), from: group.agreement(locale), to: to(locale) },
			{ locale }
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await lockGroup(ctx.db, input);
		if (row.ndaTemplateId === input.agreementId) return detail(ctx.db, row.id);
		await setGroupAgreement(ctx.db, row.id, input.agreementId);
		const group = await detail(ctx.db, row.id);
		await recordEvent(ctx.db, {
			action: 'access_group.updated',
			...audited(ctx, row.id),
			meta: {
				name: auditName(group.names),
				slug: row.slug,
				position: row.position,
				ndaTemplateId: input.agreementId
			}
		});
		return group;
	}
});

const writeTexts = setTranslationsOperation({
	...TEXTS,
	name: 'access_groups.set_translations',
	title: 'Set document group translations',
	summary: `Write a document group's name (required) and description (optional) per locale. Staff choose what a grant covers by the name, so a changed or added name waits for your person and must be the only text the call changes; a description does not wait. A locale left out is unchanged, and so is a description; one sent empty is removed. ${notRemovable('access_groups')}`,
	review: null,
	firstText: null,
	write: async (db, id, values) => {
		for (const [locale, text] of values) {
			await setGroupTranslation(db, id, locale, {
				name: text.name!,
				description: text.description ?? null
			});
		}
	}
});

export const setAccessGroupTranslations = defineOperation({
	...writeTexts,
	review: undefined,
	strongScope: 'content:publish',
	current: async (ctx, input) => {
		const { row, changed } = await readTranslationChange(ctx.db, input, TEXTS);
		const { names, descriptions } = (await getGroup(ctx.db, row.id))!;
		const texts = [...changed];
		return {
			updatedAt: row.updatedAt,
			group: await wordsOf(ctx.db, row.id),
			names,
			renamed: texts
				.map(([language, text]) => ({ language, to: text.name! }))
				.filter(({ language, to }) => !sameText(names[language], to)),
			describes: texts.some(
				([language, text]) => !sameText(descriptions[language], text.description)
			)
		};
	},
	agent: (_input, { renamed, describes }) => {
		if (renamed.length === 0) return 'allowed';
		if (describes) {
			throw new OpError('invalid', {
				field: 'translations',
				detail: 'a name must be the only text changed; save the descriptions in a call of their own'
			});
		}
		return 'confirm';
	},
	describe: (_input, { group, names, renamed }, locale) =>
		m.pending_access_group_rename(
			{
				label: group.label(locale),
				changes: renamed
					.map(({ language, to }) =>
						m.pending_access_group_name(
							{
								language: languageName(language, locale),
								from: quoted(names[language] ?? null, m.pending_none({}, { locale })),
								to: group.labelAs({ ...names, [language]: to }, language)
							},
							{ locale }
						)
					)
					.join('; ')
			},
			{ locale }
		),
	pin: (input, current) => pinUpdatedAt(input, current)
});

const removeTexts = deleteTranslationOperation({
	...TEXTS,
	name: 'access_groups.delete_translation',
	title: 'Remove document group translation',
	summary:
		"Remove a document group's name and description in one locale. It waits for your person, cannot be undone, and a locale with nothing stored is not found. The default locale's are refused.",
	refuse: (_ctx, _id, locale) => {
		if (locale !== getConfig().defaultLocale) return;
		throw new OpError('precondition', {
			field: 'locale',
			locale,
			detail: 'a name in the default locale is required'
		});
	}
});

export const deleteAccessGroupTranslation = defineOperation({
	...removeTexts,
	current: async (ctx, input) => ({
		...(await removeTexts.current!(ctx, input)),
		group: await wordsOf(ctx.db, input.id),
		detail: (await getGroup(ctx.db, input.id))!
	}),
	agent: 'confirm',
	describe: ({ locale: language }, { group, detail }, locale) => {
		const { [language]: name, ...others } = detail.names;
		const sentence = detail.descriptions[language]
			? m.pending_access_group_text_remove
			: m.pending_access_group_name_remove;
		return sentence(
			{
				label: group.label(locale),
				language: languageName(language, locale),
				name: quoted(name!, ''),
				fallback: group.labelAs(others, language)
			},
			{ locale }
		);
	}
});

const changeInput = byVersion.extend({
	add: orderListField,
	remove: orderListField,
	expectedVersions: versionsField(2 * ORDER_LIST_MAX)
});

const versionedDocument = {
	id: document.id,
	slug: document.slug,
	status: document.status,
	tier: document.tier,
	updatedAt: document.updatedAt
};

const isPublished = (row: { status: string }) => row.status === 'published';

async function titled(ctx: OpContext, rows: readonly { id: string; slug: string }[]) {
	const { documentId, title } = documentTranslation;
	const titles = await rowNames(ctx.db, documentId, title, rows);
	return (some: typeof rows, locale: Locale) =>
		some.map(({ id, slug }) => named(titles.get(id) ?? {}, locale, slug)).join(', ');
}

async function lockChange(ctx: OpContext, input: z.infer<typeof changeInput>) {
	const group = await lockGroup(ctx.db, input);
	const both = input.remove.find((id) => input.add.includes(id));
	if (both) {
		throw new OpError('invalid', { field: 'remove', detail: `document ${both} is in add too` });
	}
	const rows = await ctx.db
		.select(versionedDocument)
		.from(document)
		.where(inArray(document.id, [...input.add, ...input.remove]))
		.orderBy(asc(document.id))
		.for('no key update');
	requireVersions(input.expectedVersions, rows);
	const known = new Set(rows.map((row) => row.id));
	const missing = input.add.find((id) => !known.has(id));
	if (missing) throw new OpError('invalid', { field: 'add', detail: `no document ${missing}` });

	const members = new Set((await getGroup(ctx.db, input.id))!.documentIds);
	const joining = new Set(input.add);
	return {
		group,
		added: rows.filter((row) => joining.has(row.id) && !members.has(row.id)),
		removed: rows.filter((row) => !joining.has(row.id) && members.has(row.id))
	};
}

export const changeAccessGroupDocuments = defineOperation({
	name: 'access_groups.change_documents',
	title: 'Change the documents of a group',
	summary:
		"Add documents to a document group and remove others, by id; those in neither list stay as they are. expectedVersions, if sent, is the updatedAt you last read of the documents it names, and a call made after one changed is a conflict. Everybody whose access covers the group can open what joins it, and loses what leaves it. So a call that adds or removes a published document that is not public waits for your person, as a change of that document's groups in documents.update does. Adding one the group holds, or removing one it does not, changes nothing. It changes the updatedAt of the documents that move, so read them again before you update them.",
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	input: changeInput,
	output: groupDetail,
	current: async (ctx, input) => {
		const { group, added, removed } = await lockChange(ctx, input);
		return {
			updatedAt: group.updatedAt,
			added,
			removed,
			words: await wordsOf(ctx.db, group.id),
			titles: await titled(ctx, [...added, ...removed])
		};
	},
	agent: (_input, { added, removed }) =>
		[...added, ...removed].some(isGated) ? 'confirm' : 'allowed',
	review: {
		type: 'documents',
		when: (_input, { added, removed }) => [...added, ...removed].some(isPublished)
	},
	describe: (_input, { words, titles, added, removed }, locale) => {
		const changes = [
			added.length > 0 && m.pending_access_group_adds({ list: titles(added, locale) }, { locale }),
			removed.length > 0 &&
				m.pending_access_group_removes({ list: titles(removed, locale) }, { locale })
		].filter(Boolean);
		return withAgreement(
			m.pending_access_group_documents(
				{ label: words.label(locale), changes: changes.join('; ') },
				{ locale }
			),
			words,
			locale
		);
	},
	pin: (input, current) => ({
		...pinUpdatedAt(input, current),
		// Not the lists as sent: one named there may join or leave in its own editor meanwhile.
		add: current.added.map((row) => row.id),
		remove: current.removed.map((row) => row.id),
		expectedVersions: versionsOf([...current.added, ...current.removed])
	}),
	run: async (ctx, input) => {
		const { group, added, removed } = await lockChange(ctx, input);
		if (added.length + removed.length > 0) {
			await changeGroupMembers(
				ctx.db,
				group.id,
				added.map((row) => row.id),
				removed.map((row) => row.id)
			);
			await touchGroup(ctx.db, group.id);
			await recordEvent(ctx.db, {
				action: 'access_group.members.updated',
				...audited(ctx, group.id),
				meta: {
					name: auditName((await getGroup(ctx.db, group.id))!.names),
					slug: group.slug,
					added: added.map((row) => row.id),
					removed: removed.map((row) => row.id)
				}
			});
		}
		return detail(ctx.db, group.id);
	}
});

export const reorderAccessGroups = defineOperation({
	name: 'access_groups.reorder',
	title: 'Reorder document groups',
	summary:
		'Set the order in which the console lists the document groups: ids is every group, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict.',
	role: 'admin',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object(orderInput),
	output: z.array(groupRow),
	run: async (ctx, input) => {
		const outcome = await reorderGroups(ctx.db, input.ids, input.expectedOrder, act(ctx));
		if (outcome === 'stale') throw new OpError('conflict', { field: 'expectedOrder' });
		if (outcome === 'mismatch') {
			throw new OpError('precondition', {
				field: 'ids',
				detail: 'ids must name every document group, each once'
			});
		}
		return (await listGroups(ctx.db)).map(toList);
	}
});

const removeInput = byId.extend({
	expectedUpdatedAt: expectedUpdatedAt.optional(),
	expectedDocuments: versionsField(ORDER_LIST_MAX)
});

const inUse = () =>
	new OpError('precondition', { field: 'id', detail: 'a grant includes this group' });

async function lockRemoval(ctx: OpContext, input: z.infer<typeof removeInput>) {
	const group = await lockGroupForDelete(ctx.db, input.id);
	if (!group) throw new OpError('not_found');
	pinUpdatedAt(input, group);
	const documents = await ctx.db
		.select(versionedDocument)
		.from(document)
		.where(inArray(document.id, group.documentIds))
		.orderBy(asc(document.id));
	const { expectedDocuments } = input;
	const versions = new Map(documents.map((row) => [row.id, row.updatedAt.getTime()]));
	if (
		expectedDocuments &&
		(expectedDocuments.length !== versions.size ||
			expectedDocuments.some((row) => versions.get(row.id) !== Date.parse(row.updatedAt)))
	) {
		throw new OpError('conflict', { field: 'expectedDocuments', reason: 'stale' });
	}
	return { group, documents };
}

export const deleteAccessGroup = defineOperation({
	name: 'access_groups.delete',
	title: 'Delete document group',
	summary:
		"Delete a document group; its documents stay. One that a grant includes, ended or not, is refused. One that has an agreement, or holds a published document that is not public, waits for your person to confirm it. expectedDocuments, if sent, is the group's documents with the updatedAt you last read of each, and a call made after any joined, left or changed is a conflict.",
	role: 'admin',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	input: removeInput,
	output: z.object({ deleted: z.literal(true) }),
	current: async (ctx, input) => {
		const { group, documents } = await lockRemoval(ctx, input);
		return {
			updatedAt: group.updatedAt,
			documents,
			words: await wordsOf(ctx.db, group.id),
			hasAgreement: group.ndaTemplateId !== null,
			granted: (await groupGrantCounts(ctx.db, group.id)).all > 0,
			titles: await titled(ctx, documents)
		};
	},
	agent: (_input, { documents, hasAgreement }) =>
		hasAgreement || documents.some(isGated) ? 'confirm' : 'allowed',
	review: { type: 'documents', when: (_input, { documents }) => documents.some(isPublished) },
	describe: (_input, { words, hasAgreement, titles, documents }, locale) => {
		const list = titles(documents, locale);
		const change = m.pending_access_group_delete(
			{ label: words.label(locale), list: list || m.pending_documents_none({}, { locale }) },
			{ locale }
		);
		return hasAgreement ? withAgreement(change, words, locale) : change;
	},
	pin: (input, { granted, updatedAt, documents }) => {
		// Not in `current`: a client without the scope would learn of the grant.
		if (granted) throw inUse();
		return {
			...pinUpdatedAt(input, { updatedAt }),
			expectedDocuments: versionsOf(documents)
		};
	},
	run: async (ctx, input) => {
		const { group } = await lockRemoval(ctx, input);
		if ((await groupGrantCounts(ctx.db, group.id)).all > 0) throw inUse();
		try {
			if (!(await deleteGroup(ctx.db, input.id, act(ctx)))) throw new OpError('not_found');
		} catch (cause) {
			if (cause instanceof ScopeGroupInUse) throw inUse();
			throw cause;
		}
		return { deleted: true as const };
	}
});

export const ACCESS_GROUP_OPERATIONS = [
	listAccessGroups,
	getAccessGroup,
	createAccessGroup,
	updateAccessGroup,
	setAccessGroupTranslations,
	deleteAccessGroupTranslation,
	changeAccessGroupDocuments,
	reorderAccessGroups,
	deleteAccessGroup
];
