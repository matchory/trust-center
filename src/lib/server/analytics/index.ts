import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessGroup,
	accessGroupTranslation,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentTranslation,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import type { AnalyticsWindow } from '../../analytics-types';
import type { ScopeTier } from '../../access-types';

/**
 * Every dashboard query starts here. `audit_event` is append-only and never
 * pruned, so its size tracks the deployment's age rather than its activity —
 * the only scan affordable forever is one bounded by a range (spec §2).
 */
export function windowStart(days: AnalyticsWindow, now = new Date()): Date {
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * A company domain arriving as a path segment, which is validated rather than
 * trusted: an empty segment would match exactly the erased requesters whose
 * `company_domain` is `''`, and assemble a report about the people who asked to
 * be forgotten.
 *
 * `RULE_PATTERN` minus the wildcard, and deliberately one constant rather than
 * a copy per route — the third copy is how a route ends up with the loose
 * version. At least two dot-separated labels, so a single label like
 * `localhost` and an empty segment are both refused. Pinned by
 * tests/unit/analytics-domain.test.ts.
 */
export const COMPANY_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * The name a download row carries. `document` rows are hard-deleted
 * (`content/documents.ts`), so an `innerJoin` to `document` silently drops
 * every download whose document was removed afterwards — and the report exists
 * to be *complete for its subject* (spec §4): a download that happened must not
 * vanish because somebody tidied up the document later. Hence a `leftJoin`
 * everywhere, with the event's own `documentId` as the fallback name.
 *
 * The `deleted document` prefix is not decoration: a bare uuid reads as a slug,
 * and a reader must be able to tell a document's name from a reference to one
 * that no longer exists. `concat` rather than `||` so the expression is never
 * null — a null reaching the report's `escapeInline` would make the document
 * ungenerable for exactly the company it is about.
 *
 * Named by its title in the default locale, else its slug: a person reads a
 * document by its title everywhere (12 Dec 2026), and the report, one document
 * with no reader's locale to pick, takes the default as the content events'
 * recorded names do. The title arrives by `titleOfDocument`'s join.
 */
const documentName = sql<string>`coalesce(
	${documentTranslation.title},
	${document.slug},
	concat('deleted document ', ${auditEvent.meta}->>'documentId')
)`;

/**
 * `documentName` without the title, for the console's rankings: they key and
 * group on it, so it must name one document only, which a title does not (two
 * documents may share one), and the insights page names each by its title in
 * the reader's locale from this key.
 */
const documentKey = sql<string>`coalesce(
	${document.slug},
	concat('deleted document ', ${auditEvent.meta}->>'documentId')
)`;

/** The default locale's title of the joined document, for `documentName`. */
const titleOfDocument = () =>
	and(
		eq(documentTranslation.documentId, document.id),
		eq(documentTranslation.locale, getConfig().defaultLocale)
	);

/** The join every download read uses. See `documentName` for why it is left. */
const documentOfEvent = sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`;

export async function downloads(
	db: Db,
	days: AnalyticsWindow
): Promise<{ publicCount: number; gatedCount: number; top: { slug: string; count: number }[] }> {
	const since = windowStart(days);

	// Two independent statements over the same range, so they go together: run
	// sequentially their latencies add, and spec §7.1 measured exactly that —
	// each under the threshold, the pair over it. `admin/+page.server.ts`
	// batches its four queries the same way.
	const [[totals], top] = await Promise.all([
		// `meta.tier` rather than a join: the event records the tier it served
		// under, and a document's tier can change afterwards. What happened is
		// what the ledger said at the time.
		db
			.select({
				publicCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' = 'public')::int`,
				gatedCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' <> 'public')::int`
			})
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since))),

		db
			.select({
				// Named by `documentName`, not by `document.slug`: the totals above
				// join nothing and therefore count every download, and this ranking
				// has to agree with them (spec §4.1's disclosure names erasure as the
				// reason a download can be missing — a deleted document must not
				// become a second, unnamed reason).
				slug: documentKey,
				count: sql<number>`count(*)::int`
			})
			.from(auditEvent)
			.leftJoin(document, documentOfEvent)
			.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)))
			.groupBy(documentKey)
			.orderBy(desc(sql`count(*)`))
			.limit(10)
	]);

	return {
		publicCount: totals?.publicCount ?? 0,
		gatedCount: totals?.gatedCount ?? 0,
		top
	};
}

/**
 * Read from `access_request.status` and `access_grant`, not by replaying the
 * log: the rows carry the current state directly, and reconstructing it from
 * events would be a second implementation of state the schema already holds
 * (spec §3.2).
 */
export async function funnel(
	db: Db,
	days: AnalyticsWindow
): Promise<{
	submitted: number;
	verified: number;
	approved: number;
	denied: number;
	granted: number;
}> {
	const since = windowStart(days);

	// Batched for the reason `downloads()` gives above: the two statements share
	// nothing, so run in series their latencies simply add.
	const [[requests], [grants]] = await Promise.all([
		db
			.select({
				submitted: sql<number>`count(*)::int`,
				// Everything past `unverified` has had its address proven. The first
				// drop-off is the most interesting number on the funnel, so it must not
				// be hidden by counting a submission as a verification.
				verified: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
				approved: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'approved')::int`,
				denied: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'denied')::int`
			})
			.from(accessRequest)
			.where(gte(accessRequest.createdAt, since)),

		db
			.select({ granted: sql<number>`count(*)::int` })
			.from(accessGrant)
			.where(gte(accessGrant.grantedAt, since))
	]);

	return {
		submitted: requests?.submitted ?? 0,
		verified: requests?.verified ?? 0,
		approved: requests?.approved ?? 0,
		denied: requests?.denied ?? 0,
		granted: grants?.granted ?? 0
	};
}

/**
 * What people asked for, which is the honest replacement for view counts: the
 * portal is cached and records no views, so a view metric would be wrong by an
 * unknown factor (spec §1).
 */
export async function demand(
	db: Db,
	days: AnalyticsWindow
): Promise<{ slug: string; requests: number }[]> {
	const since = windowStart(days);

	return (
		db
			// The slug, as `downloads` ranks by `documentKey`: the page keys on it and
			// names each document by its title in the reader's locale.
			.select({ slug: document.slug, requests: sql<number>`count(*)::int` })
			.from(accessRequestDocument)
			.innerJoin(accessRequest, eq(accessRequest.id, accessRequestDocument.requestId))
			.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
			.where(gte(accessRequest.createdAt, since))
			.groupBy(document.slug)
			.orderBy(desc(sql`count(*)`))
			.limit(10)
	);
}

export type CompanyDetail = {
	domain: string;
	requesters: { id: string; name: string; email: string; firstSeenAt: Date }[];
	/**
	 * `acceptanceDueAt` is carried because it is an input to `grantState()`, the
	 * one place in this codebase that says what a grant is. Without it a reader
	 * of this type has to invent the rule, and the report did — calling an inert
	 * grant "no expiry set", which reads as open-ended access.
	 */
	grants: {
		id: string;
		grantedAt: Date;
		expiresAt: Date | null;
		acceptanceDueAt: Date | null;
		revokedAt: Date | null;
		/**
		 * The three parallel sets `access.ts` defines a scope as — "and nothing
		 * implies anything else". Tiers and groups are named, because an auditor
		 * can read `soc2-bundle` and cannot read a uuid; documents are counted,
		 * matching what `requesterDetail` shows an operator on the sibling screen
		 * rather than inventing a second way to state the same thing.
		 */
		tiers: ScopeTier[];
		groupSlugs: string[];
		documentCount: number;
	}[];
	/**
	 * Design §4's fourth bullet. `typedName` rather than the requester's name:
	 * what an acceptance records is the name the signatory typed, and that — not
	 * the profile field it may since have diverged from — is the thing the
	 * template hash attests to.
	 */
	acceptances: {
		id: string;
		acceptedAt: Date;
		typedName: string;
		templateSlug: string;
		version: number;
		templateSha256: string;
	}[];
	downloads: {
		slug: string;
		/**
		 * What tells two rows apart: `slug` is a title two documents may share, and
		 * a "Download all" writes its events in one transaction, so at one `at`.
		 */
		documentId: string;
		at: Date;
		version: number | null;
		requesterId: string;
		requesterName: string;
	}[];
};

export async function companies(
	db: Db,
	days: AnalyticsWindow
): Promise<{ domain: string; requests: number; downloads: number }[]> {
	const since = windowStart(days);

	// Attribution runs through `requester`, so an erased requester — whose
	// company_domain is emptied — falls out of every company by construction
	// rather than by a filter somebody has to remember (spec §4.1).
	return db
		.select({
			domain: requester.companyDomain,
			requests: sql<number>`count(DISTINCT ${accessRequest.id})::int`,
			downloads: sql<number>`count(DISTINCT ${auditEvent.id})::int`
		})
		.from(requester)
		.leftJoin(
			accessRequest,
			and(eq(accessRequest.requesterId, requester.id), gte(accessRequest.createdAt, since))
		)
		.leftJoin(
			auditEvent,
			and(
				// `actor_type` first, and not optional. `actor_id` is bare text shared
				// by staff, requester, API client and system actors, so matching it
				// alone is only correct by the accident that uuids do not collide
				// across tables — and `purge.ts` (the module that must reach every
				// event this one attributes) states ownership as the pair. It is also
				// what makes `audit_event_actor_idx` usable: the index is composite on
				// (actor_type, actor_id), so without the leading column this join
				// seq-scans the whole ledger.
				eq(auditEvent.actorType, 'requester'),
				eq(auditEvent.actorId, sql`${requester.id}::text`),
				eq(auditEvent.action, 'document.downloaded'),
				gte(auditEvent.at, since)
			)
		)
		.where(sql`${requester.companyDomain} <> ''`)
		.groupBy(requester.companyDomain)
		.orderBy(desc(sql`count(DISTINCT ${accessRequest.id}) + count(DISTINCT ${auditEvent.id})`))
		.limit(20);
}

/**
 * The one all-time read, bounded by subject instead of by time: its cost
 * tracks one company's own activity rather than the ledger's age (spec §2).
 */
export async function companyDetail(db: Db, domain: string): Promise<CompanyDetail> {
	// The empty domain is refused here, in JavaScript, rather than as a
	// `<> ''` clause in the query below: that clause compared a bound parameter
	// to a literal, so it read like a column filter while compiling to a
	// constant. `company_domain` is `''` for every erased requester, and this is
	// the line that keeps a report about them from being assembled (spec §4.1).
	if (domain === '') return { domain, requesters: [], grants: [], acceptances: [], downloads: [] };

	const requesters = await db
		.select({
			id: requester.id,
			name: requester.name,
			email: requester.email,
			firstSeenAt: requester.firstSeenAt
		})
		.from(requester)
		.where(eq(requester.companyDomain, domain))
		.orderBy(requester.firstSeenAt);

	const ids = requesters.map((row) => row.id);
	if (ids.length === 0)
		return { domain, requesters: [], grants: [], acceptances: [], downloads: [] };

	// All three reads depend only on `ids`, so they go together — the same
	// batching `downloads()` and `funnel()` do, and this is the slower group.
	const [grantRows, rows, acceptances] = await Promise.all([
		db
			.select({
				id: accessGrant.id,
				grantedAt: accessGrant.grantedAt,
				expiresAt: accessGrant.expiresAt,
				acceptanceDueAt: accessGrant.acceptanceDueAt,
				revokedAt: accessGrant.revokedAt
			})
			.from(accessGrant)
			.where(inArray(accessGrant.requesterId, ids))
			.orderBy(desc(accessGrant.grantedAt)),

		db
			.select({
				slug: documentName,
				documentId: sql<string>`${auditEvent.meta}->>'documentId'`,
				at: auditEvent.at,
				version: sql<number | null>`(${auditEvent.meta}->>'version')::int`,
				// Text, not a foreign key — `auditEvent.actorId` names no `references()`,
				// because `purgeRequester` must be free to null it without a constraint
				// getting in the way. Safe as a plain string here for the same reason
				// the `inArray` below is: this column already carries the id as text.
				requesterId: sql<string>`${auditEvent.actorId}`
			})
			.from(auditEvent)
			.leftJoin(document, documentOfEvent)
			.leftJoin(documentTranslation, titleOfDocument())
			// `actor_type` and `actor_id` together, which is how `purge.ts` states
			// event ownership — and the two modules must agree, because the erasure
			// boundary *is* the claim that purge reaches everything analytics
			// attributes. `actor_id` alone also cannot use the composite
			// `audit_event_actor_idx`, which made this the slowest read on the branch.
			//
			// `actor_id` is text and the ids are uuid strings, so this is a plain
			// inArray. What actually removes an erased requester from this query is
			// the domain filter above: their company_domain is blanked to '', so they
			// never make it into `ids` in the first place. The nulled actor_id below
			// is a second, independent guarantee — it matters only if `ids`
			// construction is ever loosened to admit them again.
			.where(
				and(
					eq(auditEvent.action, 'document.downloaded'),
					eq(auditEvent.actorType, 'requester'),
					inArray(auditEvent.actorId, ids)
				)
			)
			.orderBy(desc(auditEvent.at)),

		// Scoped by requester id, and deliberately **not** by
		// `nda_acceptance.company_domain` — even though that column exists, is
		// indexed, and looks like the natural filter.
		//
		// `nda_acceptance` is the one table a purge leaves identity columns
		// standing in: `purge.ts` states the Art. 17(3)(e) exemption and nulls
		// only `record_pdf_key` there, so a purged requester's `typed_name`,
		// `email` and `company_domain` all survive. Filtering on that column would
		// therefore put an erased person's typed name into the one document spec
		// §4.1 promises they are absent from — the exact failure the domain filter
		// on `requesters` exists to prevent, reintroduced through a side door.
		// `ids` excludes them by the same mechanism grants and downloads rely on.
		//
		// Both joins are inner and cannot drop a row: `version_id` and
		// `template_id` are NOT NULL and both reference under RESTRICT, so the
		// parents cannot be deleted out from under an acceptance.
		db
			.select({
				id: ndaAcceptance.id,
				acceptedAt: ndaAcceptance.acceptedAt,
				typedName: ndaAcceptance.typedName,
				// The agreement's default-locale name, else its slug, as documents are named.
				templateSlug: sql<string>`coalesce(${ndaTemplateTranslation.name}, ${ndaTemplate.slug})`,
				version: ndaTemplateVersion.version,
				templateSha256: ndaAcceptance.templateSha256
			})
			.from(ndaAcceptance)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
			.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
			.leftJoin(
				ndaTemplateTranslation,
				and(
					eq(ndaTemplateTranslation.templateId, ndaTemplate.id),
					eq(ndaTemplateTranslation.locale, getConfig().defaultLocale)
				)
			)
			.where(inArray(ndaAcceptance.requesterId, ids))
			.orderBy(desc(ndaAcceptance.acceptedAt))
	]);

	// Every grant's scope in three queries rather than three per grant, the
	// batching `requesterDetail` established for the same three sets. No
	// empty-id guard: `inArray(col, [])` renders as `false`, so a domain with no
	// grants asks three questions that correctly return nothing.
	//
	// Named by the default locale's name, else the slug, as `documentName`
	// names documents: the report has no reader's locale to pick.
	const grantIds = grantRows.map((grant) => grant.id);
	const [tierRows, groupRows, documentRows] = await Promise.all([
		db
			.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
			.from(accessGrantTier)
			.where(inArray(accessGrantTier.grantId, grantIds))
			.orderBy(asc(accessGrantTier.tier)),
		db
			.select({
				grantId: accessGrantGroup.grantId,
				slug: sql<string>`coalesce(${accessGroupTranslation.name}, ${accessGroup.slug})`
			})
			.from(accessGrantGroup)
			.innerJoin(accessGroup, eq(accessGroup.id, accessGrantGroup.groupId))
			.leftJoin(
				accessGroupTranslation,
				and(
					eq(accessGroupTranslation.groupId, accessGroup.id),
					eq(accessGroupTranslation.locale, getConfig().defaultLocale)
				)
			)
			.where(inArray(accessGrantGroup.grantId, grantIds))
			.orderBy(asc(sql`coalesce(${accessGroupTranslation.name}, ${accessGroup.slug})`)),
		db
			.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(inArray(accessGrantDocument.grantId, grantIds))
			.groupBy(accessGrantDocument.grantId)
	]);

	const tiersByGrant = groupByKey(tierRows, (row) => row.grantId);
	const groupsByGrant = groupByKey(groupRows, (row) => row.grantId);
	const documentsByGrant = new Map(documentRows.map((row) => [row.grantId, row.count]));

	const grants = grantRows.map((grant) => ({
		...grant,
		tiers: (tiersByGrant.get(grant.id) ?? []).map((row) => row.tier as ScopeTier),
		groupSlugs: (groupsByGrant.get(grant.id) ?? []).map((row) => row.slug),
		documentCount: documentsByGrant.get(grant.id) ?? 0
	}));

	// The report's whole purpose (spec §4) is naming who took what, so the
	// join back to a name happens here rather than leaving two lists for a
	// caller to reconcile. Every `requesterId` above is drawn from `ids`, which
	// is exactly the set `requesters` was built from, so the lookup cannot miss.
	const nameById = new Map(requesters.map((r) => [r.id, r.name]));
	const downloads = rows.map((row) => ({ ...row, requesterName: nameById.get(row.requesterId)! }));

	return { domain, requesters, grants, acceptances, downloads };
}
