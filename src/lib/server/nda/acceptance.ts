import { and, eq, isNull, inArray, or } from 'drizzle-orm';
import {
	accessGrant,
	accessGrantNda,
	accessRule,
	accessRuleTier,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { matchRule } from '../access/rules';
import { groupByKey } from '../collections';
import { effectiveVersion } from './templates';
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
			.where(eq(requester.id, input.requesterId))
			.limit(1);

		if (!person) throw new Error('no such requester');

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
): Promise<{ acceptanceId: string; versionId: string } | null> {
	const effective = await effectiveVersion(db, input.templateId, input.locales);
	if (!effective) return null;

	const widen = input.scope === 'domain' && (await domainIsRuleMatched(db, input.companyDomain));

	const [row] = await db
		.select({ id: ndaAcceptance.id })
		.from(ndaAcceptance)
		.where(
			and(
				eq(ndaAcceptance.versionId, effective.versionId),
				widen
					? or(
							eq(ndaAcceptance.requesterId, input.requesterId),
							eq(ndaAcceptance.companyDomain, input.companyDomain)
						)
					: eq(ndaAcceptance.requesterId, input.requesterId)
			)
		)
		.limit(1);

	return row ? { acceptanceId: row.id, versionId: effective.versionId } : null;
}

/**
 * Unlike `decideFromRules`, never honours a label-gated rule, nor a rule it shadows: a fact a third
 * party can retract must not widen an agreement or start a grant's clock.
 */
async function domainIsRuleMatched(db: Db, domain: string): Promise<boolean> {
	const rules = await db
		.select({
			id: accessRule.id,
			pattern: accessRule.pattern,
			action: accessRule.action,
			priority: accessRule.priority,
			requiredLabelId: accessRule.requiredLabelId
		})
		.from(accessRule);

	if (rules.length === 0) return false;

	const tierRows = await db
		.select({ ruleId: accessRuleTier.ruleId, tier: accessRuleTier.tier })
		.from(accessRuleTier);
	const tiersByRule = groupByKey(tierRows, (row) => row.ruleId);

	const matched = matchRule(
		rules.map((rule) => ({
			...rule,
			action: rule.action as AccessRuleAction,
			tiers: (tiersByRule.get(rule.id) ?? []).map((row) => row.tier as ScopeTier)
		})),
		domain
	);

	return matched?.action === 'auto_approve' && matched.requiredLabelId === null;
}

export const domainScopeWidens = domainIsRuleMatched;

export interface OutstandingAgreement {
	templateId: string;
	slug: string;
	name: string | null;
	description: string | null;
}

export async function outstandingAgreements(
	db: Db,
	requesterId: string,
	options: {
		locales: readonly string[];
		locale: string;
		scope: AcceptanceScope;
	}
): Promise<OutstandingAgreement[]> {
	const [person] = await db
		.select({ companyDomain: requester.companyDomain })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.limit(1);

	if (!person) return [];

	const required = await db
		.selectDistinct({ templateId: accessGrantNda.ndaTemplateId })
		.from(accessGrantNda)
		.innerJoin(accessGrant, eq(accessGrant.id, accessGrantNda.grantId))
		.where(
			and(
				eq(accessGrant.requesterId, requesterId),
				eq(accessGrantNda.disposition, 'required'),
				isNull(accessGrant.revokedAt)
			)
		);

	if (required.length === 0) return [];

	const names = await db
		.select()
		.from(ndaTemplateTranslation)
		.where(
			inArray(
				ndaTemplateTranslation.templateId,
				required.map((row) => row.templateId)
			)
		);

	const slugs = new Map(
		(
			await db
				.select({ id: ndaTemplate.id, slug: ndaTemplate.slug })
				.from(ndaTemplate)
				.where(
					inArray(
						ndaTemplate.id,
						required.map((row) => row.templateId)
					)
				)
		).map((row) => [row.id, row.slug])
	);

	const byTemplate = groupByKey(names, (row) => row.templateId);
	const outstanding: OutstandingAgreement[] = [];

	for (const row of required) {
		const held = await validAcceptance(db, {
			requesterId,
			companyDomain: person.companyDomain,
			templateId: row.templateId,
			scope: options.scope,
			locales: options.locales
		});
		if (held) continue;

		const translations = byTemplate.get(row.templateId) ?? [];
		const translation =
			translations.find((entry) => entry.locale === options.locale) ?? translations[0] ?? null;

		outstanding.push({
			templateId: row.templateId,
			slug: slugs.get(row.templateId) ?? row.templateId,
			name: translation?.name ?? null,
			description: translation?.description ?? null
		});
	}

	return outstanding;
}
