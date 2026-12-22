import { m } from '#lib/paraglide/messages.js';
import type { Word } from '../sentences';
import { eq } from 'drizzle-orm';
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
	publishedPosture,
	setPostureTranslation,
	updatePosture
} from '../../content/posture';
import type { Db } from '../../db';
import { postureStatement, postureStatementTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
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
	pinUpdatedAt,
	positionField,
	publishOnly,
	readTranslationInput,
	reviewedChange,
	reviewedText,
	translationsInput,
	URL_MAX,
	withIsoUpdatedAt
} from './shared';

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

const TRANSLATED = { required: ['label', 'statement'] } as const;

const REVIEWED = {
	slug: m.pending_field_slug,
	status: m.pending_field_status,
	linkKind: m.pending_field_link_kind,
	linkDocumentId: m.pending_field_link_document,
	linkSection: m.pending_field_link_section,
	linkUrl: m.pending_field_link_url,
	position: () => 'position'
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
		"Change a posture statement's slug, status, position, published flag and link. linkKind names the one link field that is set (linkDocumentId, linkSection or an https linkUrl); the other two must be null, and all three are null for none. Publishing and withdrawing wait for your person and must be the only change; so does moving or renaming a published statement while more than six are published, because the portal shows six. When an admin has put posture statements under review, any change to a published one waits.",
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
			position: positionField,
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
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				status: postureStatement.status,
				linkKind: postureStatement.linkKind,
				linkDocumentId: postureStatement.linkDocumentId,
				linkSection: postureStatement.linkSection,
				linkUrl: postureStatement.linkUrl,
				position: postureStatement.position,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id));
		if (!row) return null;
		return {
			...row,
			label: named(await labelsOf(ctx.db, input.id), ctx.locale, row.slug),
			publishedCount: await ctx.db.$count(postureStatement, publishedPosture())
		};
	},
	agent: (input, current) => {
		const mode = publishOnly(input, current, {
			published: (row) => row.published,
			compare: [
				'slug',
				'status',
				'linkKind',
				'linkDocumentId',
				'linkSection',
				'linkUrl',
				'position'
			],
			field: 'published'
		});
		if (mode === 'confirm' || !current?.published) return mode;
		// Past the cap, position and slug decide which statements visitors see. Any move counts, since the
		// visible ones also depend on their translations.
		const moves = input.position !== current.position || input.slug !== current.slug;
		if (!moves || current.publishedCount <= MAX_PUBLIC_POSTURE_STATEMENTS) return 'allowed';
		const nothingElse =
			input.status === current.status &&
			input.linkKind === current.linkKind &&
			input.linkDocumentId === current.linkDocumentId &&
			input.linkSection === current.linkSection &&
			input.linkUrl === current.linkUrl;
		if (!nothingElse) {
			throw new OpError('invalid', {
				field: input.position !== current.position ? 'position' : 'slug',
				detail: `more than ${MAX_PUBLIC_POSTURE_STATEMENTS} statements are published, so moving a published one must change nothing else; save the other changes first, then ask for the move alone`
			});
		}
		return 'confirm';
	},
	review: {
		type: 'posture',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		if (!current || input.published !== current.published) {
			return (input.published ? m.pending_publish : m.pending_withdraw)(
				{ item: m.pending_item_posture({ label }, { locale }) },
				{ locale }
			);
		}
		const moves = input.position !== current.position || input.slug !== current.slug;
		if (!moves || current.publishedCount <= MAX_PUBLIC_POSTURE_STATEMENTS) {
			return reviewedChange(
				m.pending_item_posture_published({ label }, { locale }),
				changesOf(input, current, REVIEWED, ['linkDocumentId'], locale, VALUE_WORDS),
				locale
			);
		}
		const renamed =
			input.slug === current.slug ? '' : ` and change its web address to ${input.slug}`;
		return `Move the published posture statement ${label} to position ${input.position}${renamed}; more than ${MAX_PUBLIC_POSTURE_STATEMENTS} are published, so this can change which ${MAX_PUBLIC_POSTURE_STATEMENTS} the portal shows`;
	},
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		const meta = {
			slug: input.slug,
			status: input.status,
			linkKind: input.linkKind,
			linkDocumentId: input.linkDocumentId,
			linkSection: input.linkSection,
			linkUrl: input.linkUrl,
			position: input.position,
			published: input.published
		};
		await updatePosture(ctx.db, input.id, meta);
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
	summary:
		"Write a posture statement's label and statement (both required) per locale. A locale left out is unchanged. When an admin has put posture statements under review, a change to a published one waits for your person.",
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
		await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, TRANSLATED);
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
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id))
			.for('update');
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
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		}
		const name = auditName(await labelsOf(ctx.db, input.id));
		if (!(await deletePosture(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'posture.deleted',
			...audited(ctx, input.id),
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

export const POSTURE_OPERATIONS = [
	listPosture,
	getPosture,
	createPostureOp,
	updatePostureOp,
	setPostureTranslations,
	deletePostureOp
];
