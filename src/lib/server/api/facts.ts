import { and, asc, eq, inArray } from 'drizzle-orm';
import { domainLabel, label } from '../db/schema';
import { recordEvent } from '../audit';
import { labelsByKey } from '../access/labels';
import { tokenLabelIds } from './tokens';
import type { Db } from '../db';

/** A key no `label` row carries. Spec §4: never an implicit create. */
export class UnknownLabel extends Error {
	constructor(readonly key: string) {
		super(`unknown label: ${key}`);
	}
}

/**
 * A key that exists but is outside this token's authority (spec §5.3, Ruling B
 * in the D2 plan). Refused rather than ignored: a silently dropped label leaves
 * a CRM believing it set something it did not.
 */
export class LabelNotPermitted extends Error {
	constructor(readonly key: string) {
		super(`label not permitted for this token: ${key}`);
	}
}

export interface FactSet {
	pattern: string;
	/** Every label on the pattern, including ones the caller does not control. */
	labels: string[];
}

/** Every label on a pattern, by key, ordered so a response is stable. */
export async function readFacts(db: Db, pattern: string): Promise<FactSet> {
	const rows = await db
		.select({ key: label.key })
		.from(domainLabel)
		.innerJoin(label, eq(label.id, domainLabel.labelId))
		.where(eq(domainLabel.pattern, pattern))
		.orderBy(asc(label.key));

	return { pattern, labels: rows.map((row) => row.key) };
}

/**
 * The declarative assert (spec §5.2): the body carries the **complete** label
 * set for the pattern, so a CRM syncs state rather than computing a diff
 * against a view of us it would have to maintain.
 *
 * Bounded by the token's authority in both directions (spec §5.3). Labels the
 * caller did not name and cannot assert are left standing — without that bound
 * a `customer`-scoped token would silently retract `partner` on every sync. The
 * response reports the full resulting set, so the caller sees what it did not
 * control.
 */
export async function assertFacts(
	db: Db,
	input: { tokenId: string; pattern: string; labelKeys: readonly string[] }
): Promise<FactSet> {
	const requested = [...new Set(input.labelKeys)];
	const known = await labelsByKey(db, requested);

	for (const key of requested) {
		if (!known.has(key)) throw new UnknownLabel(key);
	}

	const authority = new Set(await tokenLabelIds(db, input.tokenId));
	for (const key of requested) {
		if (!authority.has(known.get(key)!)) throw new LabelNotPermitted(key);
	}

	const requestedIds = new Set(requested.map((key) => known.get(key)!));

	// One transaction: a partially applied sync is a label set no caller asked
	// for, and the next PUT would report it as current state.
	const changes = await db.transaction(async (tx) => {
		const existing = await tx
			.select({ labelId: domainLabel.labelId, key: label.key })
			.from(domainLabel)
			.innerJoin(label, eq(label.id, domainLabel.labelId))
			.where(eq(domainLabel.pattern, input.pattern));

		const held = new Set(existing.map((row) => row.labelId));
		// `known` only carries the keys the *caller* named, so a label being
		// retracted — never in `known` — needs its key from the read above, or
		// `api.fact.retracted` events would record `{ pattern }` with no label
		// while `api.fact.asserted` events record both, forever (the log is
		// append-only).
		const keyOf = new Map(existing.map((row) => [row.labelId, row.key]));
		for (const [key, id] of known) keyOf.set(id, key);

		const toInsert = [...requestedIds].filter((id) => !held.has(id));
		// Only within the authority: a label the token cannot assert is not
		// retracted by its absence from the body.
		const removed = [...held].filter((id) => authority.has(id) && !requestedIds.has(id));

		// `onConflictDoNothing` plus deriving `added` from what the INSERT
		// actually returned — rather than from the `held` read above, which can
		// already be stale — is what keeps a concurrent identical PUT from
		// racing this transaction into an unhandled 23505 on
		// `domain_label_pattern_label_unique` (a 500 for a CRM that is only
		// retrying its own declaration), and is also what "one event per
		// transition" requires: a row the conflict swallowed is not a
		// transition, and must not be narrated as one.
		//
		// `toInsert` skips labels already held, so `asserted_by` freezes at
		// whichever token first asserted a label — it is never updated when a
		// different authorised token later re-asserts the same label. That is
		// deliberate: authority is per label, not per asserter, and scoping
		// retraction to the original asserting token would strand a fact the
		// moment that token is rotated. The column is provenance-of-origin
		// only; the audit log (`api.fact.asserted`/`.retracted` by `actorId`)
		// is the authority for who asserted a label most recently.
		const added =
			toInsert.length > 0
				? await tx
						.insert(domainLabel)
						.values(
							toInsert.map((labelId) => ({
								pattern: input.pattern,
								labelId,
								assertedBy: input.tokenId
							}))
						)
						.onConflictDoNothing({ target: [domainLabel.pattern, domainLabel.labelId] })
						.returning({ labelId: domainLabel.labelId })
				: [];

		// The same rule on the way out: `removed` comes from the read above, and a
		// concurrent retraction of the same label can delete the row between that
		// read and this DELETE, which then removes nothing. Only what this DELETE
		// returned is a transition this call made; narrating `removed` instead
		// wrote a retraction event for each racing caller, permanently.
		const deleted =
			removed.length > 0
				? await tx
						.delete(domainLabel)
						.where(
							and(eq(domainLabel.pattern, input.pattern), inArray(domainLabel.labelId, removed))
						)
						.returning({ labelId: domainLabel.labelId })
				: [];

		return {
			added: added.map((row) => row.labelId),
			removed: deleted.map((row) => row.labelId),
			keyOf
		};
	});

	// One event per transition, outside the transaction in the shape
	// `admin/actions.ts` uses. `subjectType`/`subjectId` name the *label*, not
	// the `domain_label` row: `deleteFact` below acts on a row per pattern, but
	// these two describe "this label was asserted/retracted", and the pattern
	// it concerns is company data that belongs in `meta`, not the subject — one
	// shape for all three fact events keeps `queryEvents` able to show one
	// label's whole history instead of splitting it by action (controller
	// ruling on this task; the brief's own draft used `domain_label` here,
	// which would have fractured it). Nothing personal reaches `meta` either
	// way (spec §8.1).
	for (const labelId of changes.added) {
		await recordEvent(db, {
			action: 'api.fact.asserted',
			actor: { type: 'api-token', id: input.tokenId },
			subjectType: 'label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: changes.keyOf.get(labelId) }
		});
	}

	for (const labelId of changes.removed) {
		await recordEvent(db, {
			action: 'api.fact.retracted',
			actor: { type: 'api-token', id: input.tokenId },
			subjectType: 'label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: changes.keyOf.get(labelId) }
		});
	}

	return readFacts(db, input.pattern);
}

/**
 * The staff lever (spec §9). Staff may delete a fact but not create one:
 * deleting is narrowing, so it does not breach "staff do not assert facts", and
 * without it a decommissioned integration's facts stand forever with no way to
 * issue a retracting PUT.
 *
 * Returns false when nothing was deleted, and records nothing in that case: the
 * log forbids DELETE, so an event describing a deletion that did not happen is
 * permanent.
 */
export async function deleteFact(db: Db, input: { id: string; staffId: string }): Promise<boolean> {
	const deleted = await db
		.delete(domainLabel)
		.where(eq(domainLabel.id, input.id))
		.returning({ pattern: domainLabel.pattern, labelId: domainLabel.labelId });

	const row = deleted[0];
	if (!row) return false;

	// `subjectId` is the label, matching the two events above (controller
	// ruling): the brief's own draft used `domain_label.id` here, which would
	// have split a label's history across two subject shapes for three actions
	// describing the same concept — `queryEvents` filters on
	// `(subjectType, subjectId)`, so that split would be silent.
	await recordEvent(db, {
		action: 'api.fact.deleted',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'label',
		subjectId: row.labelId,
		meta: { pattern: row.pattern }
	});

	return true;
}
