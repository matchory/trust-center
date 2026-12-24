import { and, asc, eq, inArray } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { SCOPE_TIERS } from '../../access-types';
import { publishedDocument } from '../content/documents';
import {
	accessGrantGroup,
	accessGrantTier,
	accessRequestTier,
	accessRuleTier,
	document
} from '../db/schema';
import type { ScopeTier } from '../../access-types';
import type { Db } from '../db';

export const PHASE_TIERS: readonly ScopeTier[] = SCOPE_TIERS;

export function honouredTiers(tiers: readonly string[]): ScopeTier[] {
	return PHASE_TIERS.filter((tier) => tiers.includes(tier));
}

export interface PostedScope {
	documentIds: string[];
	tiers: string[];
	groupIds: string[];
}

export function postedScope(form: FormData): PostedScope {
	const values = (name: string) => form.getAll(name).map(String).filter(Boolean);
	return {
		documentIds: values('documentIds'),
		tiers: values('tiers'),
		groupIds: values('groupIds')
	};
}

/** `ids` must be distinct. */
export async function allInScope(db: Db, ids: readonly string[]): Promise<boolean> {
	if (ids.length === 0) return true;
	const allowed = await db.$count(
		document,
		and(
			inArray(document.id, [...ids]),
			inArray(document.tier, [...PHASE_TIERS]),
			publishedDocument()
		)
	);
	return allowed === ids.length;
}

export class ScopeGroupInUse extends Error {}

/**
 * Reads only: `.values()` is keyed by property name and a column carries the database name,
 * so a generic write would typecheck and insert `default`.
 */
async function readSet(
	db: Db,
	table: PgTable,
	owner: PgColumn,
	ownerId: string,
	value: PgColumn
): Promise<string[]> {
	const rows = await db.select({ value }).from(table).where(eq(owner, ownerId)).orderBy(asc(value));

	return rows.map((row) => String(row.value));
}

function asTiers(values: readonly string[]): ScopeTier[] {
	return values.filter((value): value is ScopeTier =>
		(SCOPE_TIERS as readonly string[]).includes(value)
	);
}

export async function requestTiers(db: Db, requestId: string): Promise<ScopeTier[]> {
	return asTiers(
		await readSet(
			db,
			accessRequestTier,
			accessRequestTier.requestId,
			requestId,
			accessRequestTier.tier
		)
	);
}

export async function grantTiers(db: Db, grantId: string): Promise<ScopeTier[]> {
	return asTiers(
		await readSet(db, accessGrantTier, accessGrantTier.grantId, grantId, accessGrantTier.tier)
	);
}

export function grantGroups(db: Db, grantId: string): Promise<string[]> {
	return readSet(db, accessGrantGroup, accessGrantGroup.grantId, grantId, accessGrantGroup.groupId);
}

export async function ruleTiers(db: Db, ruleId: string): Promise<ScopeTier[]> {
	return asTiers(
		await readSet(db, accessRuleTier, accessRuleTier.ruleId, ruleId, accessRuleTier.tier)
	);
}

export async function setRequestTiers(
	db: Db,
	requestId: string,
	tiers: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(accessRequestTier).where(eq(accessRequestTier.requestId, requestId));
		const values = [...new Set(tiers)];
		if (values.length === 0) return;
		await tx.insert(accessRequestTier).values(values.map((tier) => ({ requestId, tier })));
	});
}

export async function setGrantTiers(
	db: Db,
	grantId: string,
	tiers: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(accessGrantTier).where(eq(accessGrantTier.grantId, grantId));
		const values = [...new Set(tiers)];
		if (values.length === 0) return;
		await tx.insert(accessGrantTier).values(values.map((tier) => ({ grantId, tier })));
	});
}

export async function setGrantGroups(
	db: Db,
	grantId: string,
	groupIds: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(accessGrantGroup).where(eq(accessGrantGroup.grantId, grantId));
		const values = [...new Set(groupIds)];
		if (values.length === 0) return;
		await tx.insert(accessGrantGroup).values(values.map((groupId) => ({ grantId, groupId })));
	});
}

export async function setRuleTiers(
	db: Db,
	ruleId: string,
	tiers: readonly string[]
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(accessRuleTier).where(eq(accessRuleTier.ruleId, ruleId));
		const values = [...new Set(tiers)];
		if (values.length === 0) return;
		await tx.insert(accessRuleTier).values(values.map((tier) => ({ ruleId, tier })));
	});
}
