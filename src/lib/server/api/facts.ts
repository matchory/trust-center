import { and, asc, eq, inArray } from 'drizzle-orm';
import { domainLabel, label } from '../db/schema';
import { recordEvent } from '../audit';
import { labelsByKey } from '../access/labels';
import { principalLabelIds } from '../service-principals/store';
import type { Db } from '../db';

export class UnknownLabel extends Error {
	constructor(readonly key: string) {
		super(`unknown label: ${key}`);
	}
}

export class LabelNotPermitted extends Error {
	constructor(readonly key: string) {
		super(`label not permitted for this client: ${key}`);
	}
}

export interface FactSet {
	pattern: string;
	labels: string[];
}

export async function readFacts(db: Db, pattern: string): Promise<FactSet> {
	const rows = await db
		.select({ key: label.key })
		.from(domainLabel)
		.innerJoin(label, eq(label.id, domainLabel.labelId))
		.where(eq(domainLabel.pattern, pattern))
		.orderBy(asc(label.key));

	return { pattern, labels: rows.map((row) => row.key) };
}

/** Labels outside the client's authority are left standing, or every sync would retract them. */
export async function assertFacts(
	db: Db,
	input: {
		principalId: string;
		credentialId: string;
		pattern: string;
		labelKeys: readonly string[];
	}
): Promise<FactSet> {
	const requested = [...new Set(input.labelKeys)];
	const known = await labelsByKey(db, requested);

	for (const key of requested) {
		if (!known.has(key)) throw new UnknownLabel(key);
	}

	const authority = new Set(await principalLabelIds(db, input.principalId));
	for (const key of requested) {
		if (!authority.has(known.get(key)!)) throw new LabelNotPermitted(key);
	}

	const requestedIds = new Set(requested.map((key) => known.get(key)!));

	const changes = await db.transaction(async (tx) => {
		const existing = await tx
			.select({ labelId: domainLabel.labelId, key: label.key })
			.from(domainLabel)
			.innerJoin(label, eq(label.id, domainLabel.labelId))
			.where(eq(domainLabel.pattern, input.pattern));

		const held = new Set(existing.map((row) => row.labelId));
		// A retracted label is never in `known`, so its key comes from the read above.
		const keyOf = new Map(existing.map((row) => [row.labelId, row.key]));
		for (const [key, id] of known) keyOf.set(id, key);

		const toInsert = [...requestedIds].filter((id) => !held.has(id));
		const removed = [...held].filter((id) => authority.has(id) && !requestedIds.has(id));

		// From what the INSERT returned, not from `held`: a concurrent identical PUT may have won the row,
		// and only a real transition gets an event.
		const added =
			toInsert.length > 0
				? await tx
						.insert(domainLabel)
						.values(
							toInsert.map((labelId) => ({
								pattern: input.pattern,
								labelId,
								assertedBy: input.principalId
							}))
						)
						.onConflictDoNothing({ target: [domainLabel.pattern, domainLabel.labelId] })
						.returning({ labelId: domainLabel.labelId })
				: [];

		// A concurrent call may have removed the row since the read.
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

	// The subject is the label, not the `domain_label` row, so one label's history stays together.
	for (const labelId of changes.added) {
		await recordEvent(db, {
			action: 'api.fact.asserted',
			actor: { type: 'service', id: input.principalId, credentialId: input.credentialId },
			subjectType: 'label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: changes.keyOf.get(labelId) }
		});
	}

	for (const labelId of changes.removed) {
		await recordEvent(db, {
			action: 'api.fact.retracted',
			actor: { type: 'service', id: input.principalId, credentialId: input.credentialId },
			subjectType: 'label',
			subjectId: labelId,
			meta: { pattern: input.pattern, label: changes.keyOf.get(labelId) }
		});
	}

	return readFacts(db, input.pattern);
}

export async function deleteFact(db: Db, input: { id: string; staffId: string }): Promise<boolean> {
	const deleted = await db
		.delete(domainLabel)
		.where(eq(domainLabel.id, input.id))
		.returning({ pattern: domainLabel.pattern, labelId: domainLabel.labelId });

	const row = deleted[0];
	if (!row) return false;

	await recordEvent(db, {
		action: 'api.fact.deleted',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'label',
		subjectId: row.labelId,
		meta: { pattern: row.pattern }
	});

	return true;
}
