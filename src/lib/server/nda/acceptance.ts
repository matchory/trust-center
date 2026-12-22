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
import { effectiveVersion, signableAgreements } from './templates';
import { agreementTitles } from './names';
import { acceptanceScope } from './settings';
import type { OwedAgreement } from './waiting';
import { grantIsLive, owedAgreements } from '../access/grants';
import type { EffectiveVersion } from './templates';
import type { AccessRuleAction, ScopeTier } from '../../access-types';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';

/**
 * Raised when the version the form rendered is no longer the one a requester
 * would be shown, or its bytes changed underneath them.
 *
 * Without this, a version published while somebody is reading produces a record
 * whose `template_sha256` pins bytes the signatory demonstrably never saw — a
 * hash that lies with the full authority of the record. The
 * `(requester_id, version_id)` constraint gives no protection: a stale version
 * is a different row and inserts cleanly.
 */
export class VersionMoved extends Error {}

export interface AcceptanceInput {
	requesterId: string;
	versionId: string;
	typedName: string;
	/** The hash of the body the form rendered, carried back from the page. */
	sha256: string;
	ip: string | null;
	ua: string | null;
	/**
	 * The enabled locales. An argument rather than a `getConfig()` call, and not
	 * optional: what counts as *the* effective version depends on which locales
	 * must be complete, so a check made without them could refuse the very
	 * version the page rendered.
	 */
	locales: readonly string[];
}

/**
 * §6.1. One transaction: re-read what is effective, refuse anything else, copy
 * the requester's identity onto the row, insert idempotently, and freeze the
 * version.
 *
 * The identity columns are copied rather than joined, for the reason the schema
 * gives: `purgeRequester` blanks them, and a record that keeps a typed name
 * while losing the email holds personal data it can no longer attach to a
 * contracting party.
 */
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

		// Re-derived inside the transaction rather than trusted from the form,
		// and through the same function the page rendered from — a second,
		// simpler "is it published" test here would disagree with the page the
		// moment a newer version stopped being locale-complete.
		const effective = await effectiveVersion(tx, version.templateId, input.locales);

		if (!effective || effective.versionId !== input.versionId) {
			throw new VersionMoved('a newer version is now in force');
		}

		// The hash is the whole point of the record, so it is matched against the
		// stored bytes rather than stored as whatever the form sent.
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
			// A double submit is the same acceptance, not a second one.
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

		// Stamped once. `first_accepted_at` is the immutability marker, and
		// moving it on a later acceptance would misdate when the version froze.
		await tx
			.update(ndaTemplateVersion)
			.set({ firstAcceptedAt: new Date() })
			.where(
				and(eq(ndaTemplateVersion.id, input.versionId), isNull(ndaTemplateVersion.firstAcceptedAt))
			);

		// Returned rather than re-read: this is the version the caller must render
		// the record from, it was resolved and validated here inside the
		// transaction, and asking again outside one invites a different answer.
		return { acceptanceId: inserted.id, created: true, effective };
	});
}

/**
 * Whether this requester is covered for this agreement right now, and by which
 * acceptance. The query §7.4's activation predicate leans on.
 *
 * Their own acceptance always counts. Under `domain` a colleague's counts as
 * well — but only for a domain an `auto_approve` rule matches. Nothing in the
 * schema distinguishes a corporate domain from `gmail.com`, and
 * `decideFromRules` returns `review` for an unmatched domain rather than
 * denying it, so without that bound one hand-approved free-mail requester would
 * satisfy the requirement for an unbounded population (§6.3).
 *
 * It is always the *effective* version that must have been accepted: §6.2 makes
 * a new version a new agreement, and an acceptance of the old one stays a true
 * record of what that person signed without being an acceptance of what the
 * document now requires.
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
	const effective = await effectiveVersion(db, input.templateId, input.locales);
	if (!effective) return null;

	// A person's own acceptance counts whatever the scope: domain scope only widens.
	const widen = input.scope === 'domain' && (await domainIsRuleMatched(db, input.companyDomain));

	const [row] = await db
		.select({ id: ndaAcceptance.id, acceptedAt: ndaAcceptance.acceptedAt })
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
		// The earliest that counts: a deadline is judged by it (`waitingVerdict`), and
		// a colleague's later acceptance must not hide one given in time.
		.orderBy(asc(ndaAcceptance.acceptedAt), asc(ndaAcceptance.id))
		.limit(1);

	return row
		? { acceptanceId: row.id, versionId: effective.versionId, acceptedAt: row.acceptedAt }
		: null;
}

/**
 * Whether an operator has deliberately said this domain is a company they deal
 * with. `matchRule` rather than a second matcher: two implementations of "which
 * rule wins" drift, and this one gates a widening.
 *
 * **It does not read `domain_label`, and it refuses a rule that carries a label
 * requirement** (inbound API spec §5.6). Not for convenience: a label-gated
 * rule does not make the statement this function asks for. It says "this
 * domain, *if* a third-party system currently vouches for it" — a condition an
 * operator wrote for auto-approval, and not evidence for widening an NDA's
 * scope to a whole domain.
 *
 * **This is deliberately inconsistent with `decideFromRules`
 * (`../access/rules.ts`), where a rule whose label *is* satisfied is honoured
 * like any other.** That is the whole point, and the inconsistency is not a bug
 * to be tidied away by sharing the filter: the two functions ask different
 * questions of the same rule table. `decideFromRules` asks "what should happen
 * to this request now", which a live fact may legitimately answer;
 * `domainIsRuleMatched` asks "has an operator stated that this is a company we
 * deal with", which a fact a third party can retract may not.
 *
 * This is what keeps spec §5.4 true rather than hoped for. Reached from
 * `narrowByAgreements` on every gated download and from `activateGrants`, which
 * starts a grant's term clock; if a label read appeared here, asserting a label
 * would activate an inert grant and retracting one would remove documents from
 * a live grant mid-term.
 *
 * Narrowing only: every rule set that widened acceptance before D2 still does,
 * and only label-gated rules — which could not previously exist — do not.
 *
 * The narrowing is structurally sharper than "label-gated rules are skipped",
 * and it is worth naming. `decideFromRules` drops label-unmet rules *before*
 * `matchRule` runs, so a lower-priority rule can win; this function keeps every
 * rule as a candidate and rejects only if a label-gated one *wins*. So a
 * high-priority label-gated rule shadows an unconditional `auto_approve`
 * underneath it and yields `false` here, where `decideFromRules` with the label
 * met would approve. Still strictly narrowing, and impossible for a rule set
 * written before D2, so the safety claim above stands — but the two functions
 * disagree in more configurations than a reader would guess.
 */
async function domainIsRuleMatched(db: Db, domain: string): Promise<boolean> {
	return (await ruleMatchedDomains(db, [domain])).has(domain);
}

/**
 * `domainIsRuleMatched` for several domains with the rules read once: the
 * invitation form asks it for a whole pasted list. One predicate, so the two
 * cannot come to answer differently.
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

/**
 * The name the §5.6 test asserts it under. The predicate it wraps is the
 * reason spec §5.4 is true, and a property that load-bearing must be
 * assertable directly rather than inferred from a download that did not happen.
 * The invitation form reads it through `ruleMatchedDomains`, for the same
 * question: whether an operator has said this domain is a company.
 */
export const domainScopeWidens = domainIsRuleMatched;

/** What a grant owes now, with where each agreement stands (`grantAgreements`). */
export interface GrantAgreements {
	deliverable: number;
	/** Of those, the documents no agreement that cannot be accepted stands before. */
	reachable: number;
	unresolvable: number;
	/** `acceptanceId` names the acceptance `acceptedAt` is the time of. */
	owed: (OwedAgreement & { acceptanceId: string | null })[];
}

/**
 * `owedAgreements` with the two facts that decide what may be said about a
 * grant: whether each agreement is already accepted, and whether it can be
 * accepted at all. A grant covering nothing published is absent, as there.
 */
export async function grantAgreements(
	db: Db,
	where: SQL | undefined,
	options: { locales: readonly string[]; scope?: AcceptanceScope }
): Promise<Map<string, GrantAgreements>> {
	const obligations = await owedAgreements(db, where);
	const requesterIds = [...new Set([...obligations.values()].map((grant) => grant.requesterId))];
	if (requesterIds.length === 0) return new Map();

	const [scope, people] = await Promise.all([
		options.scope ?? acceptanceScope(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, requesterIds))
	]);
	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	// Grants routinely share an agreement, so each question is asked once.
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
	/** What the reader reads it as; never the slug (`agreementTitles`). */
	name: string;
	description: string | null;
}

/**
 * What this requester still owes: every agreement a live grant of theirs owes
 * under the current mapping (`owedAgreements`) and which they hold no valid
 * acceptance of. The click-through's list, and the acceptance nudge's count.
 *
 * A waived agreement is not owed, exactly as the download gate does not ask
 * for it — which is why §7.3 needs the waiver recorded rather than omitted.
 * One with no version in force is not listed: there is nothing to read and
 * nothing to accept, and the documents behind it show as unavailable instead.
 */
export async function outstandingAgreements(
	db: Db,
	requesterId: string,
	options: {
		/** The enabled set, which decides which version is effective. */
		locales: readonly string[];
		/** The one to name the agreements in — the reader's, not the operator's. */
		locale: string;
		scope: AcceptanceScope;
		now?: Date;
		/** Only what this one grant owes, for a mail that speaks of that grant. */
		grantId?: string;
	}
): Promise<OutstandingAgreement[]> {
	const [person] = await db
		.select({ companyDomain: requester.companyDomain })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.limit(1);

	if (!person) return [];

	// What their live grants owe under the current mapping — the derivation the
	// download gate uses, so the list never asks for an agreement the documents
	// stopped requiring, nor omits one they require now. Live, as
	// `agreementOwed` reads it: the accept page refuses anything else.
	const owed = await owedAgreements(
		db,
		and(
			eq(accessGrant.requesterId, requesterId),
			grantIsLive(options.now ?? new Date()),
			options.grantId ? eq(accessGrant.id, options.grantId) : undefined
		)
	);
	const required = [
		...(await signableAgreements(
			db,
			[...owed.values()].flatMap((grant) => grant.owed),
			options.locales
		))
	]
		.sort()
		.map((templateId) => ({
			templateId
		}));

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

	// One `validAcceptance` per template rather than one query: the set is what
	// this one requester's grants name, which is small, and the alternative is a
	// second SQL expression of the rule `validAcceptance` already owns.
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
			name: '',
			description: translation?.description ?? null
		});
	}

	// Named as the agreement page and the record name them, by the one rule:
	// the reader's language, another, then the generic word.
	const titles = await agreementTitles(
		db,
		outstanding.map((row) => row.templateId),
		options.locale
	);
	return outstanding.map((row) => ({ ...row, name: titles.get(row.templateId)! }));
}
