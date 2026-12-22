import { and, asc, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantNda,
	accessGrantTier,
	accessGroup,
	accessRequest,
	accessRequestDocument,
	document,
	documentGroup,
	requester,
	setting
} from '../db/schema';
import { groupByKey } from '../collections';
import { validAcceptance } from '../nda/acceptance';
import { DefaultTemplateMissing, proposeFrom, proposeRequirements } from '../nda/requirements';
import { acceptanceScope, defaultTemplateId } from '../nda/settings';
import { signableAgreements } from '../nda/templates';
import {
	grantGroups,
	grantTiers,
	PHASE_TIERS,
	requestTiers,
	setGrantGroups,
	setGrantTiers
} from './scope';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import type { ScopeTier } from '../../access-types';
import type { GrantState } from '../../nda-types';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

/**
 * `locales` decides which version of an agreement is the effective one, and so
 * whether an acceptance of it is still valid (§6.2). An argument rather than a
 * `getConfig()` call, as everything below the route layer is.
 */
export interface DeliveryOptions {
	locales: readonly string[];
}

export type { GrantState };

/**
 * `expiresAt` is required rather than defaulted from config, for the same
 * reason `drainOutbox` takes its settings as arguments: a module that calls
 * `getConfig()` cannot run without a fully configured environment, which makes
 * it untestable and tells it more than it needs to know. The caller owns the
 * lookup.
 *
 * A null `expiresAt` mints an **inert** grant — one waiting on an acceptance —
 * and then `acceptanceDueAt` must say when that wait ends; the pairing is
 * `access_grant_inert_check`. Both are stated by the caller rather than
 * inferred here: which one applies follows from the requirements the approver
 * confirmed, and inferring it would re-derive their decision from this
 * function's own arguments.
 */
export async function createGrant(
	db: Db,
	input: {
		requesterId: string;
		requestId: string | null;
		documentIds: readonly string[];
		tiers: readonly ScopeTier[];
		groupIds: readonly string[];
		expiresAt: Date | null;
		acceptanceDueAt: Date | null;
		termDays: number;
	}
): Promise<{ grantId: string; expiresAt: Date | null }> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(accessGrant)
			.values({
				requesterId: input.requesterId,
				requestId: input.requestId,
				termDays: input.termDays,
				expiresAt: input.expiresAt,
				acceptanceDueAt: input.acceptanceDueAt
			})
			.returning({ id: accessGrant.id });

		if (!row) throw new Error('failed to create grant');

		if (input.documentIds.length > 0) {
			await tx
				.insert(accessGrantDocument)
				.values(
					[...new Set(input.documentIds)].map((documentId) => ({ grantId: row.id, documentId }))
				);
		}

		await setGrantTiers(tx, row.id, input.tiers);
		await setGrantGroups(tx, row.id, input.groupIds);

		return { grantId: row.id, expiresAt: input.expiresAt };
	});
}

/**
 * Whether a grant row covers a document row. Named once because it is the
 * definition of scope: three parallel sources, none implying any other. An
 * explicit document, a whole tier, or a whole group — the latter two both
 * meaning "including documents that join later".
 */
function grantCoversDocument() {
	return or(
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantDocument}
			WHERE ${accessGrantDocument.grantId} = ${accessGrant.id}
			  AND ${accessGrantDocument.documentId} = ${document.id}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantTier}
			WHERE ${accessGrantTier.grantId} = ${accessGrant.id}
			  AND ${accessGrantTier.tier} = ${document.tier}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantGroup}
			JOIN ${documentGroup}
			  ON ${documentGroup.groupId} = ${accessGrantGroup.groupId}
			WHERE ${accessGrantGroup.grantId} = ${accessGrant.id}
			  AND ${documentGroup.documentId} = ${document.id}
		)`
	)!;
}

/**
 * §4's **live**: a grant that still confers access, or still could.
 *
 * Not revoked, and either still running or still inside the window to accept —
 * `grantState`'s two live readings (`active` and `pending_acceptance`),
 * expressed as SQL.
 *
 * Named here because §4 says what happens otherwise: *if a fourth surface
 * reads this and filters liveness itself, the two will disagree in the
 * direction that is cheaper to compute.* Phase 4 wrote it inline in
 * `blockedGrants`; phase 5's take-down count is the second caller, and two
 * copies of a liveness rule is one copy that stops being maintained.
 *
 * Deliberately **not** `grantConfersDocument()` below, which is stricter: that
 * one requires `expires_at > now()` and so excludes an inert grant waiting on
 * an acceptance. Right for "can this be downloaded right now", wrong for "who
 * would lose access", because an inert grant's holder is precisely somebody
 * who would.
 */
export function grantIsLive(now: Date): SQL {
	return and(
		isNull(accessGrant.revokedAt),
		or(
			gt(accessGrant.expiresAt, now),
			and(isNull(accessGrant.expiresAt), gt(accessGrant.acceptanceDueAt, now))
		)
	)!;
}

/**
 * How many live grants would lose this document if it went away — the number
 * A6 puts next to the take-down confirmation (spec §9.5).
 *
 * Coverage is `grantCoversDocument()`, so an explicit document, a granted tier
 * and a granted group all count: an operator asking "who is relying on this"
 * does not care which of the three routes conferred it, and a count that only
 * saw explicit rows would read zero for a document every tier-scoped grant
 * covers.
 *
 * Liveness is `grantIsLive()` and not `grantConfersDocument()`'s stricter
 * reading: an inert grant confers nothing *yet*, but its holder was invited to
 * this document and would lose it, which is exactly what the warning is about.
 *
 * Counted in Postgres. The alternative is shipping one row per grant to count
 * them here, on a page load, for a number that goes in one sentence.
 */
export async function documentGrantCount(
	db: Db,
	documentId: string,
	now = new Date()
): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(accessGrant)
		.innerJoin(document, eq(document.id, documentId))
		.where(and(grantIsLive(now), grantCoversDocument()));

	// `::int` in the projection, not a bare `count(*)`: `int8` arrives as a
	// string otherwise, and this is typed `number`.
	return row?.count ?? 0;
}

/**
 * Whether a grant confers a document *right now*: it covers it, the grant is
 * live, and the document is one this phase will hand over. Every caller adds
 * only which grants it is asking about.
 *
 * This is the whole definition, named once. Splitting it — coverage here,
 * liveness pasted into each caller — is what let `countGrantDocuments` ship
 * without the expiry and revocation predicates: it was safe only because its
 * single caller pre-filtered.
 *
 * The tier and status filters are applied here rather than at grant time on
 * purpose. A document unpublished, or moved out of a granted tier, must stop
 * being downloadable immediately, without anybody revisiting existing grants.
 */
function grantConfersDocument() {
	return and(
		isNull(accessGrant.revokedAt),
		gt(accessGrant.expiresAt, sql`now()`),
		publishedDocument(),
		inArray(document.tier, [...PHASE_TIERS]),
		grantCoversDocument()
	)!;
}

/** One (grant, document) pair the scope query conferred, before the live re-check. */
interface ConferredRow {
	grantId: string;
	requesterId: string;
	documentId: string;
	expiresAt: Date | null;
	tier: string;
	/** One entry per group the document belongs to; `null` where that group carries no agreement. */
	groupTemplateIds: (string | null)[];
}

/**
 * The select both callers run. The two left joins are what make the delivery
 * re-check free in the common case: `narrowByAgreements` used to ask
 * `requirementsByDocument` before it could know the answer was "nothing is
 * gated", so every gated download and every portal list paid a round trip to
 * learn the state a deployment is in until an operator configures an agreement.
 *
 * The joins multiply a document by its group memberships, which is why the rows
 * fold back into one entry per (grant, document) — the same shape
 * `scopedDocuments` folds into, for the same reason.
 */
function conferredSelect(db: Db, where: SQL | undefined, covers: SQL = grantConfersDocument()) {
	return db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			documentId: document.id,
			expiresAt: accessGrant.expiresAt,
			tier: document.tier,
			groupTemplateId: accessGroup.ndaTemplateId
		})
		.from(accessGrant)
		.innerJoin(document, covers)
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(where);
}

/** One row of `conferredSelect`, before a document's group memberships fold together. */
interface ConferredSelectRow extends Omit<ConferredRow, 'groupTemplateIds'> {
	groupTemplateId: string | null;
}

function foldConferred(rows: readonly ConferredSelectRow[]): ConferredRow[] {
	const byPair = groupByKey(rows, (row) => `${row.grantId}:${row.documentId}`);

	return [...byPair.values()].map((bucket) => {
		// `groupByKey` never yields an empty bucket.
		const row = bucket[0]!;

		return {
			grantId: row.grantId,
			requesterId: row.requesterId,
			documentId: row.documentId,
			expiresAt: row.expiresAt,
			tier: row.tier,
			groupTemplateIds: bucket.map((entry) => entry.groupTemplateId)
		};
	});
}

/** Whether anything these rows confer can require an agreement at all. */
function rowsAreGated(rows: readonly ConferredRow[]): boolean {
	return rows.some((row) => row.tier === 'nda' || row.groupTemplateIds.some((id) => id !== null));
}

/**
 * What each document *currently* requires, and which (grant, agreement) pairs
 * are waived: the one derivation behind both the download gate and what a
 * grant owes (`owedAgreements`). The owner's decision of 2026-12-22 for
 * `AGREEMENT-OWED-VS-GATE` is that the current mapping wins everywhere, so the
 * requester's list, the console's blocked badge, activation and the gate all
 * read this rather than the `required` rows frozen at the decision.
 *
 * "Currently requires" is `proposeFrom`, the rule the approver's proposal used,
 * over each document's current groups and the current default; restating it
 * would be a second implementation of a rule that gates access. A waiver is the
 * stored `waived` row, exactly as before: an approver's waiver is a decision
 * about the grant, and it holds for as long as the mapping still asks for that
 * agreement. An `nda`-tier document with no default agreement is
 * `unresolvable`: undeliverable (§4.4 fails closed), and owing nothing anyone
 * could sign.
 */
async function currentRequirements(
	db: Db,
	rows: readonly ConferredRow[]
): Promise<{ required: Map<string, string[]>; unresolvable: Set<string>; waived: Set<string> }> {
	const [defaultTemplate, waivers] = await Promise.all([
		defaultTemplateId(db),
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.where(
				and(
					inArray(accessGrantNda.grantId, [...new Set(rows.map((row) => row.grantId))]),
					eq(accessGrantNda.disposition, 'waived')
				)
			)
	]);

	const required = new Map<string, string[]>();
	const unresolvable = new Set<string>();

	for (const row of rows) {
		if (required.has(row.documentId) || unresolvable.has(row.documentId)) continue;

		try {
			required.set(
				row.documentId,
				proposeFrom(
					[{ id: row.documentId, tier: row.tier, groupTemplateIds: row.groupTemplateIds }],
					{ defaultTemplateId: defaultTemplate }
				)
			);
		} catch (cause) {
			if (!(cause instanceof DefaultTemplateMissing)) throw cause;
			unresolvable.add(row.documentId);
		}
	}

	// One flat set rather than a map of sets: the question asked is always about
	// a (grant, template) pair, never about a grant's waivers as a group.
	return {
		required,
		unresolvable,
		waived: new Set(waivers.map((row) => `${row.grantId}:${row.templateId}`))
	};
}

/** What one grant's published documents ask of its holder right now. */
export interface GrantObligation {
	requesterId: string;
	/** Agreements its documents currently require, less the ones waived on it. */
	owed: string[];
	/** Published documents the grant could deliver once what it owes is accepted. */
	deliverable: number;
	/** What each of those asks for by itself, less the waived: empty for one that opens at once. */
	owedByDocument: string[][];
	/** Published documents nobody can open: at the `nda` tier with no default agreement (§4.4). */
	unresolvable: number;
}

/**
 * What each grant owes right now: every agreement a document it covers
 * currently requires, less the ones waived on it — the gate's own derivation
 * (`currentRequirements`), per grant rather than per document. Whether the
 * requester already holds an acceptance is the caller's question.
 *
 * Coverage ignores the clock, so an inert grant (approved, waiting on an
 * acceptance) owes what its documents require now: accepting the agreement
 * the documents ask for today is what activates it. Which grants are asked
 * about is the caller's `where`.
 *
 * "Owes nothing" has three causes, and they are told apart because only the
 * first may start a term: the documents ask for no agreement (`deliverable` is
 * above zero), every document is unresolvable (`deliverable` is zero), or the
 * grant covers nothing published, and then it is absent from the map.
 */
export async function owedAgreements(
	db: Db,
	where: SQL | undefined
): Promise<Map<string, GrantObligation>> {
	const rows = await coveredRows(db, where);
	const obligations = new Map<string, GrantObligation>();
	if (rows.length === 0) return obligations;

	// Nothing gated: the join already told us, as in `applyGate`.
	const { required, unresolvable, waived } = rowsAreGated(rows)
		? await currentRequirements(db, rows)
		: { required: new Map<string, string[]>(), unresolvable: new Set(), waived: new Set() };

	for (const row of rows) {
		const obligation = obligations.get(row.grantId) ?? {
			requesterId: row.requesterId,
			owed: [],
			deliverable: 0,
			owedByDocument: [],
			unresolvable: 0
		};
		obligations.set(row.grantId, obligation);

		if (unresolvable.has(row.documentId)) {
			obligation.unresolvable++;
			continue;
		}

		obligation.deliverable++;
		const asks = (required.get(row.documentId) ?? []).filter(
			(templateId) => !waived.has(`${row.grantId}:${templateId}`)
		);
		obligation.owedByDocument.push(asks);
		for (const templateId of asks) {
			if (!obligation.owed.includes(templateId)) obligation.owed.push(templateId);
		}
	}

	for (const obligation of obligations.values()) obligation.owed.sort();
	return obligations;
}

/** Every published document the grants cover, whether or not their clock has started. */
async function coveredRows(db: Db, where: SQL | undefined): Promise<ConferredRow[]> {
	return foldConferred(
		await conferredSelect(
			db,
			where,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())!
		)
	);
}

/**
 * §7.3's second layer. A document is deliverable only if every agreement it
 * *currently* requires is either waived on that grant or satisfied by a valid
 * acceptance.
 *
 * **This may only remove rows, never add one.** It is a filter over what the
 * scope query already conferred, which is what makes live evaluation consistent
 * with the domain-drift rule: that rule forbids recomputation which *widens* a
 * past decision, and narrowing-only is already the established pattern — it is
 * exactly what the tier filter in `grantConfersDocument` does. The invariant is
 * a test in `nda-delivery.test.ts`.
 *
 * The requirement lookup is one query over the conferred documents, and in the
 * overwhelmingly common case — no document in the set carries an agreement — it
 * is the only extra work a download pays for. Only when something is actually
 * required does this go on to read waivers and acceptances.
 *
 * "Currently requires" is `proposeFrom`, the same rule the approver's proposal
 * used, rather than a second expression of it here; "a valid acceptance" is
 * `validAcceptance`, which owns the person-versus-domain scope and the
 * `auto_approve` bound §6.3 needs. Restating either one in SQL would be a
 * second implementation of a rule that gates access, and the two would drift.
 */
async function narrowByAgreements(
	db: Db,
	rows: readonly ConferredRow[],
	options: DeliveryOptions
): Promise<ConferredRow[]> {
	return (await applyGate(db, rows, options)).delivered;
}

/** A row the gate holds back, and the owed agreements with no acceptance. */
type HeldRow = ConferredRow & { outstanding: string[] };

/**
 * The gate's verdict on every row: delivered, or held back because an agreement
 * it owes has no valid acceptance. An unresolvable document is in neither
 * list: it is not delivered, and there is no agreement that would open it.
 */
async function applyGate(
	db: Db,
	rows: readonly ConferredRow[],
	options: DeliveryOptions
): Promise<{ delivered: ConferredRow[]; held: HeldRow[] }> {
	if (rows.length === 0) return { delivered: [], held: [] };

	// Free: the join already told us. Nothing at the `nda` tier and no group
	// carrying an agreement means nothing here is gated, which is every
	// deployment until an operator configures one. This used to cost five
	// queries to discover.
	if (!rowsAreGated(rows)) return { delivered: [...rows], held: [] };

	// Independent of each other, and this is the gated download path — they go
	// together rather than one round trip at a time.
	const [{ required, unresolvable, waived }, scope, people] = await Promise.all([
		currentRequirements(db, rows),
		acceptanceScope(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, [...new Set(rows.map((row) => row.requesterId))]))
	]);

	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	// One lookup per (person, agreement), not per row: a requester's grants
	// routinely confer many documents behind the same agreement.
	const known = new Map<string, boolean>();
	const holds = async (requesterId: string, templateId: string): Promise<boolean> => {
		const cacheKey = `${requesterId}:${templateId}`;
		const cached = known.get(cacheKey);
		if (cached !== undefined) return cached;

		const companyDomain = domains.get(requesterId);
		const valid =
			companyDomain !== undefined &&
			(await validAcceptance(db, {
				requesterId,
				companyDomain,
				templateId,
				scope,
				locales: options.locales
			})) !== null;

		known.set(cacheKey, valid);
		return valid;
	};

	const delivered: ConferredRow[] = [];
	const held: HeldRow[] = [];

	for (const row of rows) {
		if (unresolvable.has(row.documentId)) continue;

		const outstanding: string[] = [];
		for (const templateId of required.get(row.documentId) ?? []) {
			if (waived.has(`${row.grantId}:${templateId}`)) continue;
			if (await holds(row.requesterId, templateId)) continue;
			outstanding.push(templateId);
		}

		if (outstanding.length === 0) delivered.push(row);
		else held.push({ ...row, outstanding });
	}

	return { delivered, held };
}

/**
 * How many documents one grant covers right now. Used by the expiry reminder,
 * which speaks about a single grant's scope — a requester holding two grants
 * must not be told the wrong number about the one that is ending — and by the
 * approval mail, which tells a requester what they just received.
 */
export async function countGrantDocuments(
	db: Db,
	grantId: string,
	options: DeliveryOptions
): Promise<number> {
	// One row, always. Until 3b this was a plain `count(*)`; 3b had to ship the
	// rows themselves so `narrowByAgreements` could filter them, which for a
	// tier-wide grant means the whole catalogue over the wire to produce an
	// integer — once per due grant, in a six-hourly job.
	//
	// The two flags are what make the aggregate safe again: when nothing the
	// grant confers is at the `nda` tier and no group it touches carries an
	// agreement, narrowing provably cannot remove a row, so there is nothing to
	// narrow and the count is the answer.
	const [summary] = await db
		.select({
			total: sql<number>`count(DISTINCT ${document.id})::int`,
			gated: sql<
				boolean | null
			>`bool_or(${document.tier} = 'nda' OR ${accessGroup.ndaTemplateId} IS NOT NULL)`
		})
		.from(accessGrant)
		.innerJoin(document, grantConfersDocument())
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(eq(accessGrant.id, grantId));

	// `bool_or` over no rows is null, and so is a grant conferring nothing —
	// both mean "nothing to narrow", and `total` is 0 there anyway.
	if (!summary) return 0;
	if (!summary.gated) return summary.total;

	const rows = foldConferred(await conferredSelect(db, eq(accessGrant.id, grantId)));

	return (await narrowByAgreements(db, rows, options)).length;
}

/**
 * How many documents one grant's scope names, whether or not its clock has
 * started. `countGrantDocuments` answers 0 for a grant still waiting on an
 * agreement, which is right for "what can they download" and wrong for the
 * invitation, which has to say what is on offer. Coverage and the document
 * filters are the same ones the live count applies; only liveness is left out.
 */
export async function countGrantScope(db: Db, grantId: string): Promise<number> {
	const [row] = await db
		.select({ total: sql<number>`count(DISTINCT ${document.id})::int` })
		.from(accessGrant)
		.innerJoin(
			document,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())
		)
		.where(eq(accessGrant.id, grantId));

	return row?.total ?? 0;
}

/**
 * Every document a requester may currently download. One query, because scope
 * is a join rather than an opaque column: three sources — explicit documents,
 * whole tiers, whole groups — unioned, and filtered to live grants and
 * documents this phase honours.
 *
 * `documentId` narrows the same question to one document, so `mayDownload` asks
 * Postgres about the row it cares about instead of fetching the whole catalogue
 * and filtering in JS.
 */
export async function grantedDocuments(
	db: Db,
	requesterId: string,
	options: DeliveryOptions & { documentId?: string }
): Promise<{ documentId: string; expiresAt: Date }[]> {
	const conferred = foldConferred(
		await conferredSelect(
			db,
			and(
				eq(accessGrant.requesterId, requesterId),
				options.documentId ? eq(document.id, options.documentId) : undefined
			)
		)
	);

	const rows = await narrowByAgreements(db, conferred, options);

	// `grantConfersDocument` requires `expires_at > now()`, so every row here has
	// one — the `!` states what the join already guarantees, not a fresh
	// assumption.
	// Two live grants can cover the same document, and one grant can cover it
	// from more than one source. The portal shows a document once, with the date
	// access actually ends, so the latest expiry wins.
	const latest = new Map<string, Date>();
	for (const row of rows) {
		const expiresAt = row.expiresAt!;
		const seen = latest.get(row.documentId);
		if (!seen || expiresAt > seen) latest.set(row.documentId, expiresAt);
	}

	return [...latest].map(([documentId, expiresAt]) => ({ documentId, expiresAt }));
}

/**
 * Documents the gate holds back, for the portal to list (spec §6.9): `waiting`
 * ones open once their holder accepts what is asked, `unavailable` ones do not,
 * because an agreement they need has no version anybody could accept.
 *
 * The gate's own verdict (`applyGate`) over every live grant, active ones
 * included: a document whose group gained an agreement mid-term is held back
 * the same way, and leaving it out would tell its holder nothing was shared
 * with them. A grant whose term has not started is held back whole, so its
 * documents share one answer: until everything it owes is accepted, not even
 * the ones asking for nothing open.
 *
 * A display read and nothing more: it confers nothing, and `mayDownload` never
 * asks it. A document at the `nda` tier with no default agreement is in neither
 * list; the console says what is wrong with it. The caller removes what is
 * already downloadable through another grant.
 */
export async function heldBackDocuments(
	db: Db,
	requesterId: string,
	options: DeliveryOptions,
	now = new Date()
): Promise<{ waiting: string[]; unavailable: string[] }> {
	const rows = await coveredRows(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(now))
	);
	const { delivered, held } = await applyGate(db, rows, options);
	if (held.length === 0) return { waiting: [], unavailable: [] };

	const signable = await signableAgreements(
		db,
		held.flatMap((row) => row.outstanding),
		options.locales
	);
	const outstandingByGrant = new Map(
		[...groupByKey(held, (row) => row.grantId)].map(([grantId, bucket]) => [
			grantId,
			bucket.flatMap((row) => row.outstanding)
		])
	);

	const waiting = new Set<string>();
	const unavailable = new Set<string>();
	for (const row of [...held, ...delivered.map((row) => ({ ...row, outstanding: [] }))]) {
		const blockers =
			row.expiresAt === null ? (outstandingByGrant.get(row.grantId) ?? []) : row.outstanding;
		if (blockers.length === 0) continue;
		const list = blockers.every((templateId) => signable.has(templateId)) ? waiting : unavailable;
		list.add(row.documentId);
	}

	// One grant may wait on something its holder can do while another does not.
	return {
		waiting: [...waiting],
		unavailable: [...unavailable].filter((id) => !waiting.has(id))
	};
}

/**
 * Whether a live grant or an open request of this requester requires this agreement, so the
 * agreement step is asked of a person rather than self-service (red-team F-02). A grant's part
 * is `owedAgreements`: the current mapping, as the gate reads it. An agreement nobody can accept
 * right now is owed by nobody, as in `outstandingAgreements`.
 */
export async function agreementOwed(
	db: Db,
	requesterId: string,
	templateId: string,
	options: DeliveryOptions,
	now = new Date()
): Promise<boolean> {
	if ((await signableAgreements(db, [templateId], options.locales)).size === 0) return false;

	// What the requester's live grants owe under the current mapping, the same
	// answer their list and the download gate give: an agreement a grant was
	// decided under but its documents no longer ask for is not owed, and one
	// they ask for now is.
	const owed = await owedAgreements(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(now))
	);
	if ([...owed.values()].some((grant) => grant.owed.includes(templateId))) return true;

	// An open request has no grant yet: what it would owe is the proposal an
	// approver would be shown for it.
	const defaultTemplate = await defaultTemplateId(db);
	const open = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(
			and(
				eq(accessRequest.requesterId, requesterId),
				inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
			)
		);

	for (const request of open) {
		const [named, tiers] = await Promise.all([
			db
				.select({ documentId: accessRequestDocument.documentId })
				.from(accessRequestDocument)
				.where(eq(accessRequestDocument.requestId, request.id)),
			requestTiers(db, request.id)
		]);

		try {
			const proposal = await proposeRequirements(
				db,
				{ documentIds: named.map((row) => row.documentId), tiers, groupIds: [] },
				{ defaultTemplateId: defaultTemplate }
			);
			if (proposal.includes(templateId)) return true;
		} catch (cause) {
			if (!(cause instanceof DefaultTemplateMissing)) throw cause;
		}
	}

	return false;
}

/** True when this requester may download this specific document. */
export async function mayDownload(
	db: Db,
	requesterId: string,
	documentId: string,
	options: DeliveryOptions
): Promise<boolean> {
	return (await grantedDocuments(db, requesterId, { ...options, documentId })).length > 0;
}

/**
 * Answers whether this call revoked the grant, so a caller records the event
 * only then: a second submit, a grant that ended by itself, or an id naming no
 * grant revokes nothing. A grant whose term has not begun can be revoked.
 */
export async function revokeGrant(db: Db, grantId: string, staffUserId: string): Promise<boolean> {
	// The `revoked_at IS NULL` predicate keeps a second revocation from moving
	// the timestamp — the first one is when access actually ended. The other two
	// keep a form from a stale tab from rewriting how an ended grant ended.
	const revoked = await db
		.update(accessGrant)
		.set({ revokedAt: new Date(), revokedByStaffId: staffUserId })
		.where(
			and(
				eq(accessGrant.id, grantId),
				isNull(accessGrant.revokedAt),
				isNull(accessGrant.closedAt),
				or(isNull(accessGrant.expiresAt), gt(accessGrant.expiresAt, sql`now()`))
			)
		)
		.returning({ id: accessGrant.id });

	return revoked.length > 0;
}

export interface AdminGrantRow {
	id: string;
	requesterId: string;
	email: string;
	name: string;
	company: string;
	tiers: ScopeTier[];
	groupIds: string[];
	documentCount: number;
	grantedAt: Date;
	expiresAt: Date | null;
	acceptanceDueAt: Date | null;
	revokedAt: Date | null;
	state: GrantState;
}

/**
 * State is derived rather than stored: a grant that lapses does so by the clock
 * passing its expiry, and a column would have to be written by something to
 * stay true.
 *
 * The order of the branches is the priority order, and it is not arbitrary.
 * Revocation wins because a person ended it. `expires_at IS NULL` then means
 * exactly one thing — waiting on an acceptance — and the deadline separates the
 * two ways that can end.
 */
export function grantState(
	row: { revokedAt: Date | null; expiresAt: Date | null; acceptanceDueAt: Date | null },
	now: Date
): GrantState {
	if (row.revokedAt) return 'revoked';

	if (row.expiresAt === null) {
		// The CHECK guarantees a deadline exists here; the `??` is for the type
		// checker, not for a row the database admits.
		return (row.acceptanceDueAt ?? now) <= now ? 'unaccepted' : 'pending_acceptance';
	}

	return row.expiresAt <= now ? 'expired' : 'active';
}

export async function listGrantsForAdmin(db: Db, now = new Date()): Promise<AdminGrantRow[]> {
	const rows = await db
		.select({
			id: accessGrant.id,
			requesterId: accessGrant.requesterId,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			revokedAt: accessGrant.revokedAt,
			email: requester.email,
			name: requester.name,
			company: requester.company
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.orderBy(desc(accessGrant.grantedAt));

	if (rows.length === 0) return [];

	// Three batched queries, not three per row: the grants page lists every
	// grant there has ever been, and a per-row query would be one round trip
	// per grant for the same answer.
	const ids = rows.map((row) => row.id);

	const [counts, tierRows, groupRows] = await Promise.all([
		// Counted in Postgres rather than by shipping one row per membership and
		// counting them here: this page lists every grant there has ever been.
		db
			.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(inArray(accessGrantDocument.grantId, ids))
			.groupBy(accessGrantDocument.grantId),
		db
			.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
			.from(accessGrantTier)
			.where(inArray(accessGrantTier.grantId, ids))
			.orderBy(asc(accessGrantTier.tier)),
		db
			.select({ grantId: accessGrantGroup.grantId, groupId: accessGrantGroup.groupId })
			.from(accessGrantGroup)
			.where(inArray(accessGrantGroup.grantId, ids))
	]);

	const countByGrant = new Map(counts.map((row) => [row.grantId, row.count]));
	const tiers = groupByKey(tierRows, (row) => row.grantId);
	const groups = groupByKey(groupRows, (row) => row.grantId);

	return rows.map((row) => ({
		...row,
		tiers: (tiers.get(row.id) ?? []).map((tier) => tier.tier as ScopeTier),
		groupIds: (groups.get(row.id) ?? []).map((group) => group.groupId),
		documentCount: countByGrant.get(row.id) ?? 0,
		state: grantState(row, now)
	}));
}

export interface AdminGrantDetail extends AdminGrantRow {
	/** For the link to the company page, which is where a domain's whole history is. */
	companyDomain: string;
	/** The term the approver chose, which is not derivable from the dates once
	 *  an inert grant's clock has not started. */
	termDays: number;
	/** Null for a staff-initiated invite: there was no request. */
	requestId: string | null;
}

/**
 * One grant, for the detail route A9's column shedding needs (spec §7.4,
 * `GRANT-DETAIL-MISSING`).
 *
 * The scope comes from `grantTiers` and `grantGroups` rather than from a fourth
 * copy of the list's batched reads: this is one row, so a per-row query *is*
 * the batched query, and the two readers cannot come to disagree about what a
 * grant's scope is.
 */
export async function getGrantForAdmin(
	db: Db,
	id: string,
	now = new Date()
): Promise<AdminGrantDetail | null> {
	const [row] = await db
		.select({
			id: accessGrant.id,
			requesterId: accessGrant.requesterId,
			requestId: accessGrant.requestId,
			termDays: accessGrant.termDays,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			revokedAt: accessGrant.revokedAt,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(eq(accessGrant.id, id))
		.limit(1);

	if (!row) return null;

	const [documents, tiers, groupIds] = await Promise.all([
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(eq(accessGrantDocument.grantId, id)),
		grantTiers(db, id),
		grantGroups(db, id)
	]);

	return {
		...row,
		tiers,
		groupIds,
		documentCount: documents[0]?.count ?? 0,
		state: grantState(row, now)
	};
}

export const GRANT_DEFAULT_DAYS_SETTING_KEY = 'access.grant_default_days';

const grantDays = z.number().int().positive().max(3650);

/**
 * How long a grant lasts when nobody names an expiry. The stored setting wins
 * over the environment's `ACCESS_GRANT_DEFAULT_DAYS`, so an operator can change
 * the term without a redeploy.
 *
 * `fallback` is an argument rather than a `getConfig()` call, for the same
 * reason `createGrant` requires `expiresAt`: a module that needs a fully
 * configured environment to answer a question about a row is untestable, and
 * the routes already own the lookup.
 *
 * A stored value that fails validation falls back rather than throwing. It is
 * reachable only by editing the table by hand, and a malformed one must not
 * take the decision page down with it.
 */
export async function defaultGrantDays(db: Db, fallback: number): Promise<number> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, GRANT_DEFAULT_DAYS_SETTING_KEY))
		.limit(1);

	const parsed = grantDays.safeParse(row?.value);
	return parsed.success ? parsed.data : fallback;
}

export async function setDefaultGrantDays(db: Db, days: number): Promise<void> {
	await db
		.insert(setting)
		.values({ key: GRANT_DEFAULT_DAYS_SETTING_KEY, value: grantDays.parse(days) })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: grantDays.parse(days), updatedAt: new Date() }
		});
}
