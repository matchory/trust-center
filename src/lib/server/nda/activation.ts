import { and, eq, inArray, isNull } from 'drizzle-orm';
import { accessGrant, accessGrantAcceptance, accessGrantNda, requester } from '../db/schema';
import { groupByKey } from '../collections';
import { validAcceptance } from './acceptance';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';

export function isActivatable(
	grant: {
		expiresAt: Date | null;
		revokedAt: Date | null;
		closedAt: Date | null;
		acceptanceDueAt: Date | null;
		required: readonly string[];
	},
	satisfied: ReadonlySet<string>,
	now: Date
): boolean {
	if (grant.expiresAt !== null) return false;
	if (grant.revokedAt !== null) return false;
	if (grant.closedAt !== null) return false;
	if (grant.acceptanceDueAt === null || grant.acceptanceDueAt <= now) return false;

	return grant.required.every((templateId) => satisfied.has(templateId));
}

export async function activateGrants(
	db: Db,
	requesterId: string,
	options: { scope: AcceptanceScope; locales: readonly string[]; now?: Date }
): Promise<{ activated: string[] }> {
	const now = options.now ?? new Date();

	const [person] = await db
		.select({ companyDomain: requester.companyDomain })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.limit(1);

	if (!person) return { activated: [] };

	const grants = await db
		.select({
			id: accessGrant.id,
			grantedAt: accessGrant.grantedAt,
			termDays: accessGrant.termDays,
			expiresAt: accessGrant.expiresAt,
			revokedAt: accessGrant.revokedAt,
			closedAt: accessGrant.closedAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt
		})
		.from(accessGrant)
		.where(and(eq(accessGrant.requesterId, requesterId), isNull(accessGrant.expiresAt)));

	if (grants.length === 0) return { activated: [] };

	const requirementRows = await db
		.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
		.from(accessGrantNda)
		.where(
			and(
				inArray(
					accessGrantNda.grantId,
					grants.map((grant) => grant.id)
				),
				eq(accessGrantNda.disposition, 'required')
			)
		);

	const requiredByGrant = groupByKey(requirementRows, (row) => row.grantId);

	const satisfied = new Set<string>();
	const acceptanceByTemplate = new Map<string, string>();

	for (const templateId of new Set(requirementRows.map((row) => row.templateId))) {
		const held = await validAcceptance(db, {
			requesterId,
			companyDomain: person.companyDomain,
			templateId,
			scope: options.scope,
			locales: options.locales
		});

		if (!held) continue;
		satisfied.add(templateId);
		acceptanceByTemplate.set(templateId, held.acceptanceId);
	}

	const activatable = grants
		.map((grant) => ({
			...grant,
			required: (requiredByGrant.get(grant.id) ?? []).map((row) => row.templateId)
		}))
		.filter((grant) => isActivatable(grant, satisfied, now));

	if (activatable.length === 0) return { activated: [] };

	await db.transaction(async (tx) => {
		for (const grant of activatable) {
			await tx
				.update(accessGrant)
				.set({
					expiresAt: new Date(now.getTime() + grant.termDays * 86_400_000),
					acceptanceDueAt: null
				})
				// Restated, so two concurrent activations cannot both start the clock.
				.where(and(eq(accessGrant.id, grant.id), isNull(accessGrant.expiresAt)));

			const acceptanceIds = [
				...new Set(
					grant.required.flatMap((templateId) => {
						const acceptanceId = acceptanceByTemplate.get(templateId);
						return acceptanceId ? [acceptanceId] : [];
					})
				)
			];

			if (acceptanceIds.length === 0) continue;

			await tx
				.insert(accessGrantAcceptance)
				.values(acceptanceIds.map((acceptanceId) => ({ grantId: grant.id, acceptanceId })))
				.onConflictDoNothing();
		}
	});

	return { activated: activatable.map((grant) => grant.id) };
}
