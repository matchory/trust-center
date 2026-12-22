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
import type { AuditEventRow } from './index';

/**
 * The names the ledger is forbidden to carry — spec §9.4's subject sentence,
 * server half.
 *
 * Requester personal data appears in `audit_event` only in `ip`, `ua` and
 * `actor_id`, never in `meta` and never in `subject_id`, because those three are
 * the only columns the erasure path may clear (spec §10, drizzle/0003 and
 * 0004). So a subject column that reads `l.reiter revoked
 * s.oyelaran@zollern.example` **cannot** read the address out of the event. It
 * joins for it, from an id, at render time. Widening `meta` instead would put an
 * address into a column that can never be corrected, which is the one thing the
 * whole audit design is built not to do.
 *
 * **Seven probes, none of which grows with the page.** Each is an index probe on
 * a primary key, each is skipped when its id set is empty, and all are issued
 * together. The log is keyset-paginated on `seq` (§5.1) and renders 100 rows; a
 * resolver that ran once per row would cost more than the count query the pager
 * exists to avoid. `queryEvents` itself is untouched — the ids are gathered in
 * memory from the page already in hand.
 *
 * Only four tables are read — `staff_user`, `requester`, `service_principal` and
 * `document` — plus the two that resolve *through* to a requester. Every other
 * subject either carries its name in `meta`, frozen as it read on the day, or
 * has no name left to find: `audit-subject.ts` decides which, and this file only
 * answers what it asks for. That is why a page of `access_rule.*` rows touches
 * the database not at all.
 */
/** One row of a detail page's history panel: the ledger's sentence, and nothing personal. */
export interface HistoryEntry {
	id: string;
	at: Date;
	action: string;
	sentence: string;
}

/**
 * A detail page's history, read the way the ledger reads it — the sentence, with
 * the permanent action name beside it. Projected rather than passed through: a
 * load's return value is serialised to the browser whether a component reads it
 * or not, and an `AuditEventRow` carries the requester's `ip` and `ua`, two of
 * the three columns their personal data is confined to.
 */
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

/** The id spaces a page can need. Keyed the way `AuditNames` is, so a probe's
 *  output keys are its input key space and nothing has to be translated. */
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

/**
 * What this page actually needs, asked of `AUDIT_SUBJECT` rather than switched
 * on `subject_type` a second time.
 *
 * One declaration, two uses: the same field that picks a row's noun says
 * whether its name has to be fetched. A row whose spec reads `meta`, `id` or
 * `none` contributes no id at all, which is what makes the no-query case true by
 * construction rather than by luck.
 */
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

		// A file's name is its *document's* title, and the file row may be gone
		// while the document is not — `document_file.deleted` is exactly that case
		// — so the id comes from `meta.documentId` rather than from the subject.
		if (spec.kind === 'document_file') {
			// `meta` is jsonb, which drizzle types as `{}` — `META_KEYS` freezes the
			// column's keys, not its type — so the read is narrowed here.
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

/** Nothing to ask for is not a query. Every probe below starts here, which is
 *  what bounds a page of meta-named rows to zero round trips. */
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

/**
 * API tokens from before #163. Each became an API client that kept its id, so
 * the events that name a token still resolve to the integration's name.
 */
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

/**
 * Documents and files together, because both name a document by its title:
 * one pass over the union of their document ids rather than one per probe.
 * A file is keyed by the file id the row's subject names but *resolved* by the
 * document id its `meta` carries, which travels with it as one string so the
 * probe stays a single `IN` over documents rather than a join to a table the
 * file may have already left.
 */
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

	const titles = await documentTitles(db, [...ids]);
	const names: AuditNames = {};
	for (const [documentId, title] of titles) {
		if (documentIds.has(documentId)) names[`document:${documentId}`] = named(title);
		for (const [fileId] of filesByDocument.get(documentId) ?? []) {
			names[`document_file:${fileId}`] = named(title);
		}
	}
	return names;
}

/**
 * Each document's title in the default locale, else in any, else its slug: a
 * document is read by its title everywhere a person reads about it, and the
 * slug is only its address. The default locale because the content events'
 * recorded names are in it too, so one ledger does not mix two.
 */
async function documentTitles(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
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
			return [row.id, nameOf(titles, defaultLocale, defaultLocale) ?? row.slug];
		})
	);
}

/**
 * What deleted documents were called, by id, read from the event each deletion
 * recorded: the rows are gone. An id with no title on record maps to null.
 */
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

/**
 * A requester by id, and the one place the erasure branch lives.
 *
 * `purgeRequester` blanks the row rather than deleting it — `email` becomes
 * `purged-<uuid>@invalid` — so a resolver that returned the column would print
 * that address into a record that can never be corrected, which is worse than
 * the uuid it replaced. The address is never selected on a purged row at all.
 */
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

/**
 * The two subjects whose name is a requester's, reached through their own row.
 *
 * A left join rather than two round trips, for the reason `access/attribution.
 * ts`'s `requestArrival` gives: `requester.id` is a primary key, so this is a
 * one-row index probe per subject rather than a second query on a page load
 * that already waits for six.
 *
 * `access_request` needs the `COALESCE`: an unverified request has no requester
 * at all and carries the typed address in `submitted_email` instead — the
 * table's own check constraint enforces exactly one of the two — and that row
 * is what the queue shows an operator, so the ledger showing it too is
 * consistent rather than a leak. A purged requester still reports erased,
 * because the join finds the row and `purged_at` is set on it.
 */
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

/** Spelled once, because "erased" must never carry a label — that is the whole
 *  point of the branch. */
const ERASED = { label: null, erased: true } as const;

function named(label: string | null): { label: string | null; erased: boolean } {
	return { label, erased: false };
}
