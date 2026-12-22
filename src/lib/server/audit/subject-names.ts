import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import {
	ACTOR_LOOKUP,
	AUDIT_SUBJECT,
	auditSubjectSentence,
	type AuditNames
} from '#lib/admin/audit-subject.ts';
import { nameOf } from '#lib/admin/names.ts';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import {
	accessGrant,
	accessRequest,
	auditEvent,
	servicePrincipal,
	document,
	documentTranslation,
	requester,
	staffUser
} from '../db/schema';
import type { Db } from '../db';
import { queryEvents, type AuditEventRow } from './index';

/** Names are looked up at render time, because the log must never carry requester personal data. */
export interface HistoryEntry {
	id: string;
	at: Date;
	action: string;
	sentence: string;
}

/** Projected: a load's return value reaches the browser, and a row carries `ip` and `ua`. */
export async function auditHistory(
	db: Db,
	rows: readonly AuditEventRow[]
): Promise<HistoryEntry[]> {
	const names = await resolveAuditNames(db, rows);

	return rows.map((row) => ({
		id: row.id,
		at: row.at,
		action: row.action,
		sentence: auditSubjectSentence(row, names)
	}));
}

export const subjectHistory = async (db: Db, subjectType: string, subjectId: string) =>
	auditHistory(db, await queryEvents(db, { subjectType, subjectId, limit: 5 }));

export async function resolveAuditNames(
	db: Db,
	rows: readonly AuditEventRow[]
): Promise<AuditNames> {
	const ids = collectIds(rows);

	const resolved = await Promise.all([
		probeStaff(db, ids.staff),
		probeRequesters(db, ids.requester),
		probeTokens(db, ids.api_token),
		probePrincipals(db, ids.service_principal),
		probeDocumentsAndFiles(db, ids.document, ids.document_file),
		probeThroughRequester(db, 'access_request', ids.access_request),
		probeThroughRequester(db, 'access_grant', ids.access_grant)
	]);

	return Object.assign({}, ...resolved) as AuditNames;
}

type IdSets = Record<
	| 'staff'
	| 'requester'
	| 'api_token'
	| 'service_principal'
	| 'document'
	| 'document_file'
	| 'access_request'
	| 'access_grant',
	Set<string>
>;

function collectIds(rows: readonly AuditEventRow[]): IdSets {
	const ids: IdSets = {
		staff: new Set(),
		requester: new Set(),
		api_token: new Set(),
		service_principal: new Set(),
		document: new Set(),
		document_file: new Set(),
		access_request: new Set(),
		access_grant: new Set()
	};

	for (const row of rows) {
		const table = ACTOR_LOOKUP[row.actorType];
		if (table && row.actorId) ids[table].add(row.actorId);

		const spec = AUDIT_SUBJECT[row.action];
		if (!spec || spec.name.from !== 'lookup') continue;

		// From `meta`, as the file's row may be gone while its document is not.
		if (spec.kind === 'document_file') {
			const documentId = (row.meta as Record<string, unknown> | null)?.['documentId'];
			if (row.subjectId && typeof documentId === 'string') {
				ids.document_file.add(`${row.subjectId}:${documentId}`);
			}
			continue;
		}

		if (row.subjectId && spec.kind in ids) ids[spec.kind as keyof IdSets].add(row.subjectId);
	}

	return ids;
}

function empty(ids: Set<string>): boolean {
	return ids.size === 0;
}

async function probeStaff(db: Db, ids: Set<string>): Promise<AuditNames> {
	if (empty(ids)) return {};

	const rows = await db
		.select({ id: staffUser.id, email: staffUser.email })
		.from(staffUser)
		.where(inArray(staffUser.id, [...ids]));

	return Object.fromEntries(rows.map((row) => [`staff:${row.id}`, named(row.email)]));
}

/** Tokens became API clients that kept their id, so old events still resolve. */
async function probeTokens(db: Db, ids: Set<string>): Promise<AuditNames> {
	if (empty(ids)) return {};

	const rows = await db
		.select({ id: servicePrincipal.id, name: servicePrincipal.name })
		.from(servicePrincipal)
		.where(inArray(servicePrincipal.id, [...ids]));

	return Object.fromEntries(rows.map((row) => [`api_token:${row.id}`, named(row.name)]));
}

async function probePrincipals(db: Db, ids: Set<string>): Promise<AuditNames> {
	if (empty(ids)) return {};

	const rows = await db
		.select({ id: servicePrincipal.id, name: servicePrincipal.name })
		.from(servicePrincipal)
		.where(inArray(servicePrincipal.id, [...ids]));

	return Object.fromEntries(rows.map((row) => [`service_principal:${row.id}`, named(row.name)]));
}

/** `pairs` holds `fileId:documentId`, as the file's own row may be gone. */
async function probeDocumentsAndFiles(
	db: Db,
	documentIds: Set<string>,
	pairs: Set<string>
): Promise<AuditNames> {
	const filesByDocument = groupByKey(
		[...pairs].map((pair) => pair.split(':') as [string, string]),
		([, documentId]) => documentId
	);
	const ids = new Set([...documentIds, ...filesByDocument.keys()]);
	if (empty(ids)) return {};

	const titles = await documentTitles(db, [...ids], getConfig().defaultLocale);
	const names: AuditNames = {};
	for (const [documentId, title] of titles) {
		if (documentIds.has(documentId)) names[`document:${documentId}`] = named(title);
		for (const [fileId] of filesByDocument.get(documentId) ?? []) {
			names[`document_file:${fileId}`] = named(title);
		}
	}
	return names;
}

export async function documentTitles(
	db: Db,
	ids: readonly string[],
	locale: string
): Promise<Map<string, string>> {
	if (ids.length === 0) return new Map();

	const [rows, translations] = await Promise.all([
		db
			.select({ id: document.id, slug: document.slug })
			.from(document)
			.where(inArray(document.id, [...ids])),
		db
			.select({
				id: documentTranslation.documentId,
				locale: documentTranslation.locale,
				title: documentTranslation.title
			})
			.from(documentTranslation)
			.where(inArray(documentTranslation.documentId, [...ids]))
	]);
	const { defaultLocale } = getConfig();
	const byDocument = groupByKey(translations, (entry) => entry.id);
	return new Map(
		rows.map((row) => {
			const own = byDocument.get(row.id) ?? [];
			const titles = Object.fromEntries(own.map((entry) => [entry.locale, entry.title]));
			return [row.id, nameOf(titles, locale, defaultLocale) ?? row.slug];
		})
	);
}

export async function deletedDocumentNames(
	db: Db,
	ids: readonly string[]
): Promise<Map<string, string | null>> {
	const names = new Map<string, string | null>(ids.map((id) => [id, null]));
	if (ids.length === 0) return names;
	const events = await db
		.select({ id: auditEvent.subjectId, name: sql<string | null>`${auditEvent.meta} ->> 'name'` })
		.from(auditEvent)
		.where(
			and(
				eq(auditEvent.subjectType, 'document'),
				inArray(auditEvent.subjectId, [...ids]),
				eq(auditEvent.action, 'document.deleted')
			)
		);
	for (const event of events) if (event.id) names.set(event.id, event.name);
	return names;
}

/** A purged row's `email` is a placeholder, so it is never selected. */
async function probeRequesters(db: Db, ids: Set<string>): Promise<AuditNames> {
	if (empty(ids)) return {};

	const rows = await db
		.select({ id: requester.id, email: requester.email, purged: isNotNull(requester.purgedAt) })
		.from(requester)
		.where(inArray(requester.id, [...ids]));

	return Object.fromEntries(
		rows.map((row) => [`requester:${row.id}`, row.purged ? ERASED : named(row.email)])
	);
}

/** An unverified request has no requester, only `submitted_email`, hence the COALESCE. */
async function probeThroughRequester(
	db: Db,
	kind: 'access_request' | 'access_grant',
	ids: Set<string>
): Promise<AuditNames> {
	if (empty(ids)) return {};

	const rows =
		kind === 'access_request'
			? await db
					.select({
						id: accessRequest.id,
						email: sql<
							string | null
						>`coalesce(${requester.email}, ${accessRequest.submittedEmail})`,
						purged: isNotNull(requester.purgedAt)
					})
					.from(accessRequest)
					.leftJoin(requester, eq(requester.id, accessRequest.requesterId))
					.where(inArray(accessRequest.id, [...ids]))
			: await db
					.select({
						id: accessGrant.id,
						email: sql<string | null>`${requester.email}`,
						purged: isNotNull(requester.purgedAt)
					})
					.from(accessGrant)
					.leftJoin(requester, eq(requester.id, accessGrant.requesterId))
					.where(inArray(accessGrant.id, [...ids]));

	return Object.fromEntries(
		rows.map((row) => [`${kind}:${row.id}`, row.purged ? ERASED : named(row.email)])
	);
}

const ERASED = { label: null, erased: true } as const;

function named(label: string | null): { label: string | null; erased: boolean } {
	return { label, erased: false };
}
