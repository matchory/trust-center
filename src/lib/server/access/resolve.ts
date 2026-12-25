import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { accessGrant, requester } from '../db/schema';
import { validAcceptance } from '../nda/acceptance';
import { acceptanceScopeSetting } from '../nda/settings';
import { signableAgreements } from '../nda/templates';
import { agreementsAsked, grantCoverage, type CoveredItem, type GrantCoverage } from './coverage';
import { grantIsLive, grantIsRunning } from './grant-state';
import type { GatedTier } from '../../content-types';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';
import type { OwedAgreement } from '../nda/waiting';

/**
 * Only `open` lets anybody read anything, and only a running grant has it. `starting`: nothing is
 * left to accept, the grant's clock has yet to start. `waiting`: an acceptance would open it.
 * `unavailable`: it lacks a file, or an agreement nobody can accept now stands in the way.
 */
export type ItemState = 'open' | 'starting' | 'waiting' | 'unavailable' | 'unresolvable' | 'ended';

export interface ResolvedGrant extends Omit<GrantCoverage, 'items'> {
	items: (CoveredItem & { state: ItemState })[];
	/** Everything it asks for, accepted or not. */
	owed: (OwedAgreement & { acceptanceId: string | null })[];
	/** Documents, and tiers of answers, that open once what it owes is accepted. */
	deliverable: number;
	/** Of those, the ones whose agreements can all be accepted. */
	reachable: number;
	unresolvable: number;
}

const opensSomething = (item: CoveredItem) => item.kind === 'answers' || item.hasFile;

/**
 * `where` alone says which grants, ended ones included. Pass `documentId` for running grants only: a
 * waiting one opens as a whole, on everything it asks for.
 */
export async function resolveGrants(
	db: Db,
	where: SQL | undefined,
	options: { locales: readonly string[]; scope?: AcceptanceScope; documentId?: string }
): Promise<Map<string, ResolvedGrant>> {
	const grants = await grantCoverage(db, where, { documentId: options.documentId });
	const owedBy = new Map([...grants].map(([grantId, grant]) => [grantId, agreementsAsked(grant)]));
	const [signable, accepted] = await Promise.all([
		signableAgreements(db, [...owedBy.values()].flat(), options.locales),
		acceptances(
			db,
			[...grants].map(([grantId, { requesterId }]) => ({
				requesterId,
				templateIds: owedBy.get(grantId)!
			})),
			options
		)
	]);

	return new Map(
		[...grants].map(([grantId, grant]) => {
			const owed = owedBy.get(grantId)!.map((templateId) => {
				const held = accepted.get(`${grant.requesterId}:${templateId}`);
				return {
					templateId,
					signable: signable.has(templateId),
					acceptedAt: held?.acceptedAt ?? null,
					acceptanceId: held?.acceptanceId ?? null
				};
			});
			const missing = owed.filter((agreement) => !agreement.acceptedAt);
			const offered = grant.items.filter((item) => item.asks && opensSomething(item));

			const stateOf = (item: CoveredItem): ItemState => {
				if (!item.asks) return 'unresolvable';
				if (grant.phase === 'ended') return 'ended';
				const blockers =
					grant.phase === 'waiting'
						? missing
						: missing.filter(({ templateId }) => item.asks!.includes(templateId));
				if (blockers.length > 0) {
					return blockers.every((agreement) => agreement.signable) ? 'waiting' : 'unavailable';
				}
				if (grant.phase === 'running') return 'open';
				return opensSomething(item) ? 'starting' : 'unavailable';
			};

			return [
				grantId,
				{
					...grant,
					items: grant.items.map((item) => ({ ...item, state: stateOf(item) })),
					owed,
					deliverable: offered.length,
					reachable: offered.filter((item) => item.asks!.every((id) => signable.has(id))).length,
					unresolvable: grant.items.filter((item) => !item.asks).length
				}
			];
		})
	);
}

/** As `requesterId:templateId`. */
async function acceptances(
	db: Db,
	asked: readonly { requesterId: string; templateIds: readonly string[] }[],
	options: { locales: readonly string[]; scope?: AcceptanceScope }
) {
	const held = new Map<string, Awaited<ReturnType<typeof validAcceptance>>>();
	const asking = asked.filter((grant) => grant.templateIds.length > 0);
	if (asking.length === 0) return held;

	const [scope, people] = await Promise.all([
		options.scope ?? acceptanceScopeSetting.get(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, [...new Set(asking.map((grant) => grant.requesterId))]))
	]);
	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	for (const { requesterId, templateIds } of asking) {
		for (const templateId of templateIds) {
			const key = `${requesterId}:${templateId}`;
			if (held.has(key)) continue;
			held.set(
				key,
				await validAcceptance(db, {
					requesterId,
					companyDomain: domains.get(requesterId)!,
					templateId,
					scope,
					locales: options.locales
				})
			);
		}
	}
	return held;
}

export interface ResolvedAccess {
	documents: {
		open: { documentId: string; expiresAt: Date }[];
		waiting: string[];
		unavailable: string[];
	};
	/** The tiers whose answers this person can read now, and how many there are. */
	answers: Map<GatedTier, number>;
	/** What they can accept now and have not. */
	owed: string[];
}

/** Everything one person has: a document two grants cover counts by the better of the two. */
export async function resolveAccess(
	db: Db,
	requesterId: string,
	options: { locales: readonly string[]; scope?: AcceptanceScope; now?: Date }
): Promise<ResolvedAccess> {
	const grants = await resolveGrants(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(options.now ?? new Date())),
		options
	);

	const open = new Map<string, Date>();
	const waiting = new Set<string>();
	const unavailable = new Set<string>();
	const answers = new Map<GatedTier, number>();
	const owed = new Set<string>();
	for (const grant of grants.values()) {
		for (const templateId of stillOwed(grant)) owed.add(templateId);
		for (const item of grant.items) {
			if (item.kind === 'answers') {
				if (item.state === 'open') answers.set(item.tier, item.count);
			} else if (item.state === 'open') {
				const latest = open.get(item.documentId);
				if (!latest || grant.expiresAt! > latest) open.set(item.documentId, grant.expiresAt!);
			} else if (item.state === 'waiting') waiting.add(item.documentId);
			else if (item.state === 'unavailable') unavailable.add(item.documentId);
		}
	}

	const notOpen = [...waiting].filter((id) => !open.has(id));
	return {
		documents: {
			open: [...open].map(([documentId, expiresAt]) => ({ documentId, expiresAt })),
			waiting: notOpen,
			unavailable: [...unavailable].filter((id) => !open.has(id) && !waiting.has(id))
		},
		answers,
		owed: [...owed].sort()
	};
}

export interface ItemCounts {
	/** With a file: one without gives nobody anything to read. */
	documentCount: number;
	answerCount: number;
}

/** `covered` leaves out what no agreement could open, and ignores whether the grant has started. */
export function countItems(
	grant: ResolvedGrant | undefined
): Record<'open' | 'covered', ItemCounts> {
	const count = (items: readonly CoveredItem[]) => ({
		documentCount: items.filter((item) => item.kind === 'document' && item.hasFile).length,
		answerCount: items.reduce((sum, item) => sum + (item.kind === 'answers' ? item.count : 0), 0)
	});
	const items = grant?.items ?? [];
	return {
		open: count(items.filter((item) => item.state === 'open')),
		covered: count(items.filter((item) => item.state !== 'unresolvable'))
	};
}

export async function resolveGrant(
	db: Db,
	grantId: string,
	options: { locales: readonly string[]; scope?: AcceptanceScope }
): Promise<ResolvedGrant | undefined> {
	return (await resolveGrants(db, eq(accessGrant.id, grantId), options)).get(grantId);
}

export const stillOwed = (grant: ResolvedGrant): string[] =>
	grant.owed.flatMap((row) => (row.signable && !row.acceptedAt ? [row.templateId] : []));

/** Asked again on every delivery, for one document, of the grants that run now. */
export async function mayDownload(
	db: Db,
	requesterId: string,
	documentId: string,
	options: { locales: readonly string[] }
): Promise<boolean> {
	const grants = await resolveGrants(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsRunning()),
		{ locales: options.locales, documentId }
	);
	return [...grants.values()].some((grant) => grant.items.some((item) => item.state === 'open'));
}
