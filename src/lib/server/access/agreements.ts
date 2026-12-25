import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { groupByKey } from '../collections';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	ndaTemplate,
	ndaTemplateTranslation,
	requester
} from '../db/schema';
import { validAcceptance } from '../nda/acceptance';
import { agreementTitles } from '../nda/names';
import { DefaultTemplateMissing, proposeRequirements } from '../nda/requirements';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../nda/settings';
import { signableAgreements } from '../nda/templates';
import { agreementsAsked, grantCoverage, owedAgreements } from './coverage';
import { grantIsLive } from './grant-state';
import { requestTiers } from './scope';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';
import type { ResolvedAccess } from './resolve';
import type { OwedAgreement } from '../nda/waiting';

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
			reachable: grant.owedByItem.filter((asks) => asks.every((id) => signable.has(id))).length,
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

export async function outstandingAgreements(
	db: Db,
	access: ResolvedAccess,
	options: { locale: string }
): Promise<OutstandingAgreement[]> {
	const { owed } = access;
	if (owed.length === 0) return [];

	const [slugRows, translations] = await Promise.all([
		db
			.select({ id: ndaTemplate.id, slug: ndaTemplate.slug })
			.from(ndaTemplate)
			.where(inArray(ndaTemplate.id, owed)),
		db.select().from(ndaTemplateTranslation).where(inArray(ndaTemplateTranslation.templateId, owed))
	]);
	const slugs = new Map(slugRows.map((row) => [row.id, row.slug]));
	const byTemplate = groupByKey(translations, (row) => row.templateId);

	const titles = await agreementTitles(db, owed, options.locale);
	return owed.map((templateId) => {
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

export async function agreementOwed(
	db: Db,
	requesterId: string,
	templateId: string,
	options: { locales: readonly string[] },
	now = new Date()
): Promise<boolean> {
	if ((await signableAgreements(db, [templateId], options.locales)).size === 0) return false;

	const grants = await grantCoverage(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(now))
	);
	if ([...grants.values()].some((grant) => agreementsAsked(grant).includes(templateId)))
		return true;

	const defaultTemplate = await defaultTemplateSetting.get(db);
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
