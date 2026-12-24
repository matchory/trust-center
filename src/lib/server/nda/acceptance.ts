import { and, asc, eq, isNull, inArray, or, type SQL } from 'drizzle-orm';
import {
	accessGrant,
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
import { getConfig } from '../config';
import { effectiveVersion, signableAgreements, versionsInForce } from './templates';
import { agreementTitles } from './names';
import { acceptanceScopeSetting } from './settings';
import type { OwedAgreement } from './waiting';
import { grantIsLive, owedAgreements } from '../access/grants';
import { answerAccess } from '../access/your-answers';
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

export interface GrantAgreements {
	deliverable: number;
	/** Of those, the ones whose agreements can all be accepted. */
	reachable: number;
	unresolvable: number;
	owed: (OwedAgreement & { acceptanceId: string | null })[];
}

export async function grantAgreements(
	db: Db,
	where: SQL | undefined,
	options: { locales: readonly string[]; scope?: AcceptanceScope }
): Promise<Map<string, GrantAgreements>> {
	const obligations = await owedAgreements(db, where);
	const requesterIds = [...new Set([...obligations.values()].map((grant) => grant.requesterId))];
	if (requesterIds.length === 0) return new Map();

	const [scope, people] = await Promise.all([
		options.scope ?? acceptanceScopeSetting.get(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, requesterIds))
	]);
	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	const signable = await signableAgreements(
		db,
		[...obligations.values()].flatMap((grant) => grant.owed),
		options.locales
	);
	const accepted = new Map<string, Awaited<ReturnType<typeof validAcceptance>>>();
	const result = new Map<string, GrantAgreements>();

	for (const [grantId, grant] of obligations) {
		const owed: GrantAgreements['owed'] = [];
		for (const templateId of grant.owed) {
			const key = `${grant.requesterId}:${templateId}`;
			if (!accepted.has(key)) {
				const held = await validAcceptance(db, {
					requesterId: grant.requesterId,
					companyDomain: domains.get(grant.requesterId)!,
					templateId,
					scope,
					locales: options.locales
				});
				accepted.set(key, held);
			}
			owed.push({
				templateId,
				acceptedAt: accepted.get(key)?.acceptedAt ?? null,
				acceptanceId: accepted.get(key)?.acceptanceId ?? null,
				signable: signable.has(templateId)
			});
		}
		result.set(grantId, {
			deliverable: grant.deliverable,
			reachable: grant.owedByDocument.filter((asks) => asks.every((id) => signable.has(id))).length,
			unresolvable: grant.unresolvable,
			owed
		});
	}

	return result;
}

export interface OutstandingAgreement {
	templateId: string;
	slug: string;
	name: string;
	description: string | null;
}

/** An agreement with no version in force is left out: there is nothing to accept. */
export async function outstandingAgreements(
	db: Db,
	requesterId: string,
	options: {
		locale: string;
		now?: Date;
		grantId?: string;
	}
): Promise<OutstandingAgreement[]> {
	const locales = getConfig().locales;
	const scope = await acceptanceScopeSetting.get(db);

	const [person] = await db
		.select({ companyDomain: requester.companyDomain })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.limit(1);

	if (!person) return [];

	const owed = await owedAgreements(
		db,
		and(
			eq(accessGrant.requesterId, requesterId),
			grantIsLive(options.now ?? new Date()),
			options.grantId ? eq(accessGrant.id, options.grantId) : undefined
		)
	);
	const forAnswers = options.grantId ? null : (await answerAccess(db, requesterId)).owed;
	const required = [
		...(await signableAgreements(
			db,
			[...[...owed.values()].flatMap((grant) => grant.owed), ...(forAnswers ? [forAnswers] : [])],
			locales
		))
	].sort();

	if (required.length === 0) return [];

	const [slugRows, translations] = await Promise.all([
		db
			.select({ id: ndaTemplate.id, slug: ndaTemplate.slug })
			.from(ndaTemplate)
			.where(inArray(ndaTemplate.id, required)),
		db
			.select()
			.from(ndaTemplateTranslation)
			.where(inArray(ndaTemplateTranslation.templateId, required))
	]);
	const slugs = new Map(slugRows.map((row) => [row.id, row.slug]));
	const byTemplate = groupByKey(translations, (row) => row.templateId);

	const outstanding: string[] = [];
	for (const templateId of required) {
		const held = await validAcceptance(db, {
			requesterId,
			companyDomain: person.companyDomain,
			templateId,
			scope,
			locales
		});
		if (!held) outstanding.push(templateId);
	}

	const titles = await agreementTitles(db, outstanding, options.locale);
	return outstanding.map((templateId) => {
		const own = byTemplate.get(templateId) ?? [];
		return {
			templateId,
			slug: slugs.get(templateId) ?? templateId,
			name: titles.get(templateId)!,
			description:
				(own.find((entry) => entry.locale === options.locale) ?? own[0])?.description ?? null
		};
	});
}
