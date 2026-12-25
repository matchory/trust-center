import { and, asc, eq, isNull, or } from 'drizzle-orm';
import {
	accessRule,
	accessRuleTier,
	ndaAcceptance,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { matchRule } from '../access/rules';
import { groupByKey } from '../collections';
import { effectiveVersion, versionsInForce } from './templates';
import type { EffectiveVersion } from './templates';
import type { AccessRuleAction, ScopeTier } from '../../access-types';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';

/** Without this the record could pin the hash of a text the signatory never saw. */
export class VersionMoved extends Error {}

export interface AcceptanceInput {
	requesterId: string;
	versionId: string;
	typedName: string;
	sha256: string;
	ip: string | null;
	ua: string | null;
	locales: readonly string[];
}

export class RequesterErased extends Error {}

export async function recordAcceptance(
	db: Db,
	input: AcceptanceInput
): Promise<{ acceptanceId: string; created: boolean; effective: EffectiveVersion }> {
	return db.transaction(async (tx) => {
		const [version] = await tx
			.select({ templateId: ndaTemplateVersion.templateId })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, input.versionId))
			.limit(1);

		if (!version) throw new VersionMoved('no such version');

		const effective = await effectiveVersion(tx, version.templateId, input.locales);

		if (!effective || effective.versionId !== input.versionId) {
			throw new VersionMoved('a newer version is now in force');
		}

		const rendered = Object.values(effective.bodies).some((body) => body.sha256 === input.sha256);
		if (!rendered) throw new VersionMoved('the body changed while it was being read');

		const [person] = await tx
			.select({
				email: requester.email,
				company: requester.company,
				companyDomain: requester.companyDomain
			})
			.from(requester)
			.where(and(eq(requester.id, input.requesterId), isNull(requester.purgedAt)))
			.for('share');

		if (!person) throw new RequesterErased('the requester does not exist or was erased');

		const [inserted] = await tx
			.insert(ndaAcceptance)
			.values({
				requesterId: input.requesterId,
				versionId: input.versionId,
				typedName: input.typedName,
				templateSha256: input.sha256,
				ip: input.ip,
				ua: input.ua,
				email: person.email,
				company: person.company,
				companyDomain: person.companyDomain
			})
			.onConflictDoNothing({
				target: [ndaAcceptance.requesterId, ndaAcceptance.versionId]
			})
			.returning({ id: ndaAcceptance.id });

		if (!inserted) {
			const [existing] = await tx
				.select({ id: ndaAcceptance.id })
				.from(ndaAcceptance)
				.where(
					and(
						eq(ndaAcceptance.requesterId, input.requesterId),
						eq(ndaAcceptance.versionId, input.versionId)
					)
				)
				.limit(1);

			if (!existing) throw new Error('conflicting acceptance vanished');
			return { acceptanceId: existing.id, created: false, effective };
		}

		await tx
			.update(ndaTemplateVersion)
			.set({ firstAcceptedAt: new Date() })
			.where(
				and(eq(ndaTemplateVersion.id, input.versionId), isNull(ndaTemplateVersion.firstAcceptedAt))
			);

		return { acceptanceId: inserted.id, created: true, effective };
	});
}

/**
 * Under `domain` a colleague's acceptance counts too, but only where an `auto_approve` rule matches:
 * otherwise one free-mail signatory would cover everybody at that provider.
 */
export async function validAcceptance(
	db: Db,
	input: {
		requesterId: string;
		companyDomain: string;
		templateId: string;
		scope: AcceptanceScope;
		locales: readonly string[];
	}
): Promise<{ acceptanceId: string; versionId: string; acceptedAt: Date } | null> {
	const inForce = (await versionsInForce(db, [input.templateId], input.locales)).get(
		input.templateId
	);
	if (!inForce) return null;

	const { companyDomain } = input;
	const widen =
		input.scope === 'domain' && (await ruleMatchedDomains(db, [companyDomain])).has(companyDomain);

	const [row] = await db
		.select({ id: ndaAcceptance.id, acceptedAt: ndaAcceptance.acceptedAt })
		.from(ndaAcceptance)
		.where(
			and(
				eq(ndaAcceptance.versionId, inForce.id),
				widen
					? or(
							eq(ndaAcceptance.requesterId, input.requesterId),
							eq(ndaAcceptance.companyDomain, companyDomain)
						)
					: eq(ndaAcceptance.requesterId, input.requesterId)
			)
		)
		// The earliest: a deadline is judged by it, and a later one must not hide one given in time.
		.orderBy(asc(ndaAcceptance.acceptedAt), asc(ndaAcceptance.id))
		.limit(1);

	return row ? { acceptanceId: row.id, versionId: inForce.id, acceptedAt: row.acceptedAt } : null;
}

/**
 * Unlike `decideFromRules`, never honours a label-gated rule, nor a rule it shadows: a fact a third
 * party can retract must not widen an agreement or start a grant's clock.
 */
export async function ruleMatchedDomains(db: Db, domains: readonly string[]): Promise<Set<string>> {
	if (domains.length === 0) return new Set();
	const rules = await db
		.select({
			id: accessRule.id,
			pattern: accessRule.pattern,
			action: accessRule.action,
			priority: accessRule.priority,
			requiredLabelId: accessRule.requiredLabelId
		})
		.from(accessRule);

	if (rules.length === 0) return new Set();

	const tierRows = await db
		.select({ ruleId: accessRuleTier.ruleId, tier: accessRuleTier.tier })
		.from(accessRuleTier);
	const tiersByRule = groupByKey(tierRows, (row) => row.ruleId);

	const forMatching = rules.map((rule) => ({
		...rule,
		action: rule.action as AccessRuleAction,
		tiers: (tiersByRule.get(rule.id) ?? []).map((row) => row.tier as ScopeTier)
	}));

	return new Set(
		domains.filter((domain) => {
			const matched = matchRule(forMatching, domain);
			return matched?.action === 'auto_approve' && matched.requiredLabelId === null;
		})
	);
}
