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

const TRANSLATED = { required: ['label', 'statement'] } as const;

/** What `posture.update` names when it waits under review; the flag has its own rule. */
const REVIEWED = {
	slug: 'web address',
	status: 'status',
	linkKind: 'link kind',
	linkDocumentId: 'linked document',
	linkSection: 'linked section',
	linkUrl: 'link',
	position: 'position'
} as const;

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
		// The portal shows the first six published statements by position, then
		// slug (`listPublicPostureStatements`). Past six, a published statement's
		// place decides which ones visitors see, so moving it is decided as a
		// withdrawal is. Any move, not only one across the sixth place: which six
		// a visitor gets also depends on which have a translation they can read.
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
	describe: (input, current) => {
		if (!current || input.published !== current.published) {
			return `${input.published ? 'Publish' : 'Withdraw'} the posture statement ${current?.label ?? input.slug}`;
		}
		const moves = input.position !== current.position || input.slug !== current.slug;
		if (!moves || current.publishedCount <= MAX_PUBLIC_POSTURE_STATEMENTS) {
			return reviewedChange(
				`published posture statement ${current.label}`,
				changesOf(input, current, REVIEWED, ['linkDocumentId'])
			);
		}
		const renamed =
			input.slug === current.slug ? '' : ` and change its web address to ${input.slug}`;
		return `Move the published posture statement ${current.label} to position ${input.position}${renamed}; more than ${MAX_PUBLIC_POSTURE_STATEMENTS} are published, so this can change which ${MAX_PUBLIC_POSTURE_STATEMENTS} the portal shows`;
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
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
	describe: (input, current) =>
		reviewedText(
			`published posture statement ${current?.label ?? input.id}`,
			readTranslationInput(input.translations, TRANSLATED).keys()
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
	// Deleting a published statement takes it off the portal: a change of what
	// visitors see, which is the person's to confirm, as a withdrawal is.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: postureStatement.slug,
				published: postureStatement.published,
				updatedAt: postureStatement.updatedAt
			})
			.from(postureStatement)
			.where(eq(postureStatement.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await labelsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current) =>
		`Delete the published posture statement ${current?.label ?? input.id}`,
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, postureStatement, input.id, input.expectedUpdatedAt);
		}
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await labelsOf(ctx.db, input.id));
		if (!(await deletePosture(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'posture.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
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
