import { and, eq } from 'drizzle-orm';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentFile,
	documentTranslation,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { withholdMeta, type AuditAction } from '../audit/meta-keys';
import type { AuditEventRow } from '../audit';
import { requestTiers } from '../access/scope';
import { groupByKey } from '../collections';
import { localizePath, pickInAnyLanguage, pickTranslation } from '../../i18n/locale';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import { approvableAsRequested } from '../access/decide';
import { namesAllRequested, type RequestedScope } from './channels/facts';
import type { AppPath } from '../../page-path';
import type { Db } from '../db';
import type { ChatDecision, EventModel } from './model';

export type EnrichedEvent = Omit<EventModel, 'deliveryId'>;

export type EnrichOutcome =
	| { kind: 'model'; model: EnrichedEvent }
	| { kind: 'skip'; reason: 'subject_purged' | 'subject_missing' };

export interface EnrichContext {
	baseUrl: string;
	locale: string;
}

interface Enriched {
	data: Record<string, unknown>;
	summary: string;
	link: string | null;
	verified?: boolean;
	about?: EventModel['about'];
}

type Enricher = (
	db: Db,
	row: AuditEventRow,
	context: EnrichContext
) => Promise<Enriched | { skip: 'purged' | 'missing' }>;

interface PersonIdentity {
	name: string;
	email: string;
	company: string;
	companyDomain: string;
}

/** Tested on `purged_at`, not blank columns: a purge writes a placeholder into `email`. */
type IdentityResult = { skip: 'missing' } | { skip: 'purged' } | { person: PersonIdentity };

function identity(row: typeof requester.$inferSelect | undefined): IdentityResult {
	if (!row) return { skip: 'missing' };
	if (row.purgedAt !== null) return { skip: 'purged' };

	return {
		person: {
			name: row.name,
			email: row.email,
			company: row.company,
			companyDomain: row.companyDomain
		}
	};
}

async function loadRequester(db: Db, id: string | null) {
	if (id === null) return undefined;
	const [row] = await db.select().from(requester).where(eq(requester.id, id)).limit(1);
	return row;
}

/** An invited person exists before they do anything; whatever they do takes a confirmed address. */
async function hasConfirmedAddress(db: Db, requesterId: string): Promise<boolean> {
	const [event] = await db
		.select({ seq: auditEvent.seq })
		.from(auditEvent)
		.where(and(eq(auditEvent.actorType, 'requester'), eq(auditEvent.actorId, requesterId)))
		.limit(1);
	return event !== undefined;
}

async function requestedScope(db: Db, requestId: string, locale: string): Promise<RequestedScope> {
	const [tiers, rows] = await Promise.all([
		requestTiers(db, requestId),
		db
			.select({
				id: document.id,
				slug: document.slug,
				tier: document.tier,
				locale: documentTranslation.locale,
				title: documentTranslation.title
			})
			.from(accessRequestDocument)
			.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
			.leftJoin(documentTranslation, eq(documentTranslation.documentId, document.id))
			.where(eq(accessRequestDocument.requestId, requestId))
			.orderBy(document.position, document.id, documentTranslation.locale)
	]);

	return {
		tiers,
		documents: [...groupByKey(rows, (row) => row.id).values()].map((translations) => {
			const { id, slug, tier } = translations[0]!;
			const picked = pickInAnyLanguage(
				translations.flatMap(({ locale, title }) =>
					locale !== null && title !== null ? [{ locale, value: title }] : []
				),
				locale,
				locale
			);
			return { id, slug, title: picked?.value.value ?? slug, tier };
		})
	};
}

const enrichAccessRequest: Enricher = async (db, row, context) => {
	if (row.subjectId === null) return { skip: 'missing' };

	const [request] = await db
		.select()
		.from(accessRequest)
		.where(eq(accessRequest.id, row.subjectId))
		.limit(1);
	if (!request) return { skip: 'missing' };

	const [requester, requested, [grant]] = await Promise.all([
		loadRequester(db, request.requesterId),
		requestedScope(db, request.id, context.locale),
		db
			.select({
				id: accessGrant.id,
				termDays: accessGrant.termDays,
				expiresAt: accessGrant.expiresAt,
				acceptanceDueAt: accessGrant.acceptanceDueAt
			})
			.from(accessGrant)
			.where(eq(accessGrant.requestId, request.id))
			.limit(1)
	]);

	const person = identity(requester);
	if ('skip' in person) return person;

	const open =
		row.action === 'access_request.pending' &&
		(OPEN_REQUEST_STATUSES as readonly string[]).includes(request.status);
	const approvable =
		open && namesAllRequested(requested) && (await approvableAsRequested(db, request.id));
	const decisions: ChatDecision[] = !open ? [] : approvable ? ['approve', 'deny'] : ['deny'];

	return {
		data: {
			...person.person,
			requestId: request.id,
			status: request.status,
			justification: request.justification,
			requested,
			...(row.meta as Record<string, unknown> | null),
			...(grant
				? {
						grantId: grant.id,
						termDays: grant.termDays,
						expiresAt: grant.expiresAt?.toISOString() ?? null,
						acceptanceDueAt: grant.acceptanceDueAt?.toISOString() ?? null
					}
				: {}),
			...(request.reason !== null ? { reason: request.reason } : {})
		},
		summary: summaryFor(row.action, person.person.company),
		link: `${context.baseUrl}${localizePath(`/admin/requests/${request.id}`, context.locale)}`,
		about: {
			requesterId: request.requesterId!,
			openRequestId: row.action === 'access_request.pending' ? request.id : null,
			decisions
		}
	};
};

type Grant = typeof accessGrant.$inferSelect;

const enrichGrant =
	(summary: (grant: Grant, company: string) => string): Enricher =>
	async (db, row, context) => {
		if (row.subjectId === null) return { skip: 'missing' };

		const [grant] = await db
			.select()
			.from(accessGrant)
			.where(eq(accessGrant.id, row.subjectId))
			.limit(1);
		if (!grant) return { skip: 'missing' };

		const person = identity(await loadRequester(db, grant.requesterId));
		if ('skip' in person) return person;

		return {
			data: {
				...person.person,
				...(row.meta as Record<string, unknown> | null),
				grantId: grant.id,
				termDays: grant.termDays,
				expiresAt: grant.expiresAt?.toISOString() ?? null,
				revokedAt: grant.revokedAt?.toISOString() ?? null
			},
			summary: summary(grant, person.person.company),
			link: `${context.baseUrl}${localizePath('/admin/grants', context.locale)}`,
			verified: await hasConfirmedAddress(db, grant.requesterId),
			about: { requesterId: grant.requesterId, openRequestId: null }
		};
	};

/** Never from `nda_acceptance`: its columns survive an erasure as evidence, not for export. */
const enrichNdaAcceptance =
	(verb: 'accepted' | 'downloaded'): Enricher =>
	async (db, row, context) => {
		if (row.subjectId === null) return { skip: 'purged' };

		const [acceptance] = await db
			.select({
				id: ndaAcceptance.id,
				requesterId: ndaAcceptance.requesterId,
				acceptedAt: ndaAcceptance.acceptedAt,
				slug: ndaTemplate.slug,
				version: ndaTemplateVersion.version
			})
			.from(ndaAcceptance)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
			.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
			.where(eq(ndaAcceptance.id, row.subjectId))
			.limit(1);
		if (!acceptance) return { skip: 'missing' };

		const person = identity(await loadRequester(db, acceptance.requesterId));
		if ('skip' in person) return person;

		return {
			data: {
				...person.person,
				acceptanceId: acceptance.id,
				template: acceptance.slug,
				version: acceptance.version,
				acceptedAt: acceptance.acceptedAt.toISOString()
			},
			summary:
				verb === 'accepted'
					? `${person.person.company} accepted ${acceptance.slug} v${acceptance.version}`
					: `${person.person.company} downloaded their ${acceptance.slug} record`,
			link: `${context.baseUrl}${localizePath(`/admin/requesters/${acceptance.requesterId}`, context.locale)}`,
			about: { requesterId: acceptance.requesterId, openRequestId: null }
		};
	};

const enrichDocumentDownloaded: Enricher = async (db, row, context) => {
	if (row.subjectId === null) return { skip: 'missing' };

	const [rows, requesterRow] = await Promise.all([
		db
			.select({
				id: documentFile.id,
				locale: documentFile.locale,
				version: documentFile.version,
				documentId: document.id,
				slug: document.slug,
				tier: document.tier,
				translationLocale: documentTranslation.locale,
				title: documentTranslation.title
			})
			.from(documentFile)
			.innerJoin(document, eq(document.id, documentFile.documentId))
			.leftJoin(documentTranslation, eq(documentTranslation.documentId, document.id))
			.where(eq(documentFile.id, row.subjectId)),
		loadRequester(db, row.actorId)
	]);
	const file = rows[0];
	if (!file) return { skip: 'missing' };

	const picked = pickTranslation(
		rows
			.filter((candidate) => candidate.translationLocale !== null)
			.map((candidate) => ({ locale: candidate.translationLocale!, value: candidate.title })),
		context.locale,
		context.locale
	);

	const document_ = {
		documentId: file.documentId,
		slug: file.slug,
		title: picked?.value ?? file.slug,
		tier: file.tier,
		locale: file.locale,
		version: file.version
	};

	if (row.actorId === null) {
		// Only the public tier is served without a session, so here an erasure cleared the actor.
		if ((row.meta as { tier?: string } | null)?.tier !== 'public') return { skip: 'purged' };

		return {
			data: document_,
			summary: `${document_.title} was downloaded`,
			link: `${context.baseUrl}${localizePath(`/admin/documents/${file.documentId}`, context.locale)}`,
			verified: false
		};
	}

	const person = identity(requesterRow);
	if ('skip' in person) return person;

	return {
		data: { ...person.person, ...document_ },
		summary: `${person.person.company} downloaded ${document_.title}`,
		link: `${context.baseUrl}${localizePath(`/admin/documents/${file.documentId}`, context.locale)}`,
		about: { requesterId: row.actorId, openRequestId: null }
	};
};

const enrichExpiry =
	(
		verb: 'expires' | 'expired',
		path: (row: AuditEventRow, meta: Record<string, unknown>) => AppPath
	): Enricher =>
	async (_db, row, context) => {
		const meta = (row.meta as Record<string, unknown> | null) ?? {};
		return {
			data: meta,
			summary: `${String(meta.name)} ${verb} on ${String(meta.validUntil)}`,
			link: `${context.baseUrl}${localizePath(path(row, meta), context.locale)}`
		};
	};

const documentPath = (_row: AuditEventRow, meta: Record<string, unknown>): AppPath =>
	`/admin/documents/${String(meta.documentId)}`;
const certificationPath = (row: AuditEventRow): AppPath => `/admin/certifications/${row.subjectId}`;

const enrichReviewDue =
	(section: 'certifications' | 'controls' | 'documents' | 'subprocessors'): Enricher =>
	async (_db, row, context) => {
		const meta = (row.meta as Record<string, unknown> | null) ?? {};
		const name = String(meta.name);
		return {
			data: meta,
			summary:
				meta.dueOn === null
					? `${name} has not been reviewed yet`
					: meta.overdue
						? `The review of ${name} has been overdue since ${String(meta.dueOn)}`
						: `The review of ${name} is due by ${String(meta.dueOn)}`,
			link: `${context.baseUrl}${localizePath(`/admin/${section}/${row.subjectId}`, context.locale)}`
		};
	};

/** `access_request.submitted` is deliberately absent: its data is unverified public-form input. */
const ENRICHERS: Record<string, Enricher> = {
	'access_request.pending': enrichAccessRequest,
	'access_request.approved': enrichAccessRequest,
	'access_request.denied': enrichAccessRequest,
	'access_request.info_requested': enrichAccessRequest,
	'access_request.closed': enrichAccessRequest,
	'access_grant.invited': enrichGrant((_grant, company) => `${company} was invited`),
	'access_grant.activated': enrichGrant((_grant, company) => `Access for ${company} began`),
	// No expiry means the term never began.
	'access_grant.revoked': enrichGrant((grant, company) =>
		grant.expiresAt
			? `Access for ${company} was revoked`
			: `The approval of access for ${company} was revoked before it began`
	),
	'access_grant.closed': enrichGrant(
		(_grant, company) => `The approval of access for ${company} lapsed before it began`
	),
	'access_grant.agreement_waived': enrichGrant(
		(_grant, company) => `An agreement was waived for the access of ${company}`
	),
	'nda_acceptance.recorded': enrichNdaAcceptance('accepted'),
	'nda_record.downloaded': enrichNdaAcceptance('downloaded'),
	'document.downloaded': enrichDocumentDownloaded,
	'certification.review_due': enrichReviewDue('certifications'),
	'document.review_due': enrichReviewDue('documents'),
	'control.review_due': enrichReviewDue('controls'),
	'subprocessor.review_due': enrichReviewDue('subprocessors'),
	'document.expiring': enrichExpiry('expires', documentPath),
	'document.expired': enrichExpiry('expired', documentPath),
	'certification.expiring': enrichExpiry('expires', certificationPath),
	'certification.expired': enrichExpiry('expired', certificationPath)
} satisfies Partial<Record<AuditAction, Enricher>>;

function summaryFor(action: string, company?: string): string {
	const words = action.replace(/[._]/g, ' ');
	const sentence = words.charAt(0).toUpperCase() + words.slice(1);
	return company ? `${sentence} — ${company}` : sentence;
}

/** An endpoint may be a third party, so it gets no key that is withheld from consumers. */
export async function enrichEvent(
	db: Db,
	row: AuditEventRow,
	context: EnrichContext
): Promise<EnrichOutcome> {
	const outcome = await buildModel(db, row, context);
	if (outcome.kind === 'skip') return outcome;

	return {
		kind: 'model',
		model: { ...outcome.model, data: withholdMeta(row.action, outcome.model.data) }
	};
}

async function buildModel(
	db: Db,
	row: AuditEventRow,
	context: EnrichContext
): Promise<EnrichOutcome> {
	const shared = {
		action: row.action,
		at: row.at,
		eventId: row.id,
		seq: String(row.seq),
		subject:
			row.subjectType !== null && row.subjectId !== null
				? { type: row.subjectType, id: row.subjectId }
				: null,
		actor: { type: row.actorType, id: row.actorId }
	};

	const enricher = ENRICHERS[row.action];

	if (enricher) {
		const result = await enricher(db, row, context);
		if ('skip' in result) {
			return {
				kind: 'skip',
				reason: result.skip === 'purged' ? 'subject_purged' : 'subject_missing'
			};
		}

		return {
			kind: 'model',
			model: {
				...shared,
				...result,
				verified: result.verified ?? true,
				about: result.about ?? null
			}
		};
	}

	return {
		kind: 'model',
		model: {
			...shared,
			verified: false,
			data: (row.meta as Record<string, unknown> | null) ?? {},
			summary: summaryFor(row.action),
			link: null,
			about: null
		}
	};
}
