import { and, eq, inArray } from 'drizzle-orm';
import { isInviteAddress, MAX_BULK_INVITES } from '../../admin/invite-addresses';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { getBranding } from '../content/branding';
import { accessGrant, accessRequest, requester } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { domainOf, findOrCreateInvitedRequester } from '../identity/requester';
import { enqueueEmail } from '../mail/queue';
import { activateGrants } from '../nda/activation';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	recordRequirements,
	RequirementNotRenderable,
	type RequirementChoice
} from '../nda/requirements';
import {
	acceptanceDueDaysSetting,
	acceptanceScopeSetting,
	defaultTemplateSetting
} from '../nda/settings';
import { readSettings } from '../settings';
import { announceStartedGrant } from './expiry';
import { countGrantAnswerScope, countGrantScope } from './coverage';
import { countGrantDocuments, createGrant } from './grants';
import { grantIsLive } from './grant-state';
import { labelIdsForDomain } from './labels';
import { decideFromRules, listRules } from './rules';
import { allInScope, honouredTiers } from './scope';
import type { Db } from '../db';

export class InviteRejected extends Error {}

export class InviteDeniedByRule extends Error {
	constructor(readonly rule: { id: string; pattern: string; note: string | null }) {
		super(`invitation to a domain denied by access rule ${rule.id}`);
	}
}

export type InviteSkip = 'holds_grant' | 'open_request';

export class InviteSkipped extends Error {
	constructor(readonly reason: InviteSkip) {
		super(`invitation skipped: ${reason}`);
	}
}

/** Advisory: `inviteRequester` decides again under a lock. */
export async function skippedInvitations(
	db: Db,
	emails: readonly string[]
): Promise<Map<string, InviteSkip>> {
	const byAddress = new Map(emails.map((email) => [email.trim().toLowerCase(), email]));
	if (byAddress.size === 0) return new Map();

	const people = await db
		.select({ id: requester.id, email: requester.email })
		.from(requester)
		.where(inArray(requester.email, [...byAddress.keys()]));
	if (people.length === 0) return new Map();
	const ids = people.map((person) => person.id);

	const [grants, requests] = await Promise.all([
		db
			.select({ requesterId: accessGrant.requesterId })
			.from(accessGrant)
			.where(and(inArray(accessGrant.requesterId, ids), grantIsLive(new Date()))),
		db
			.select({ requesterId: accessRequest.requesterId })
			.from(accessRequest)
			.where(
				and(
					inArray(accessRequest.requesterId, ids),
					inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
				)
			)
	]);
	const holding = new Set(grants.map((row) => row.requesterId));
	const asking = new Set(requests.map((row) => row.requesterId));

	const skipped = new Map<string, InviteSkip>();
	for (const person of people) {
		const reason = holding.has(person.id)
			? 'holds_grant'
			: asking.has(person.id)
				? 'open_request'
				: null;
		if (reason) skipped.set(byAddress.get(person.email)!, reason);
	}
	return skipped;
}

/** Locks the requester's row, so a concurrent second invitation sees the first one's grant. */
async function invitationSkip(tx: Db, requesterId: string): Promise<InviteSkip | null> {
	await tx
		.select({ id: requester.id })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.for('update');

	const [grant] = await tx
		.select({ id: accessGrant.id })
		.from(accessGrant)
		.where(and(eq(accessGrant.requesterId, requesterId), grantIsLive(new Date())))
		.limit(1);
	if (grant) return 'holds_grant';

	const [request] = await tx
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(
			and(
				eq(accessRequest.requesterId, requesterId),
				inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
			)
		)
		.limit(1);
	return request ? 'open_request' : null;
}

/** Name and company are written only for an address nobody holds yet. */
export interface Invitee {
	email: string;
	name: string;
	company: string;
}

export interface InviteInput {
	email: string;
	name: string;
	company: string;
	locale: string;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	termDays: number;
	staffUserId: string;
	/** An id, not a boolean: a confirmation must not clear a different rule written since. */
	confirmedDenyRuleId?: string | null;
	origin: Origin;
}

export async function inviteRequester(
	db: Db,
	input: InviteInput
): Promise<{
	requesterId: string;
	grantId: string;
	inert: boolean;
	agreementCount: number;
}> {
	const tiers = honouredTiers(input.tiers);
	const documentIds = [...new Set(input.documentIds)];
	const groupIds = [...new Set(input.groupIds)];

	if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
		throw new InviteRejected('empty scope: an invitation must grant something');
	}

	const config = getConfig();

	return db.transaction(async (tx) => {
		const person = await findOrCreateInvitedRequester(tx, {
			email: input.email,
			name: input.name,
			company: input.company,
			locale: input.locale
		});

		const skip = await invitationSkip(tx, person.id);
		if (skip) throw new InviteSkipped(skip);

		const domain = domainOf(input.email.trim());
		const rules = await listRules(tx);
		const decision = decideFromRules(rules, domain, await labelIdsForDomain(tx, domain));

		const deniedBy =
			decision.action === 'deny' && decision.ruleId
				? rules.find((rule) => rule.id === decision.ruleId)
				: undefined;

		if (deniedBy && input.confirmedDenyRuleId !== deniedBy.id) {
			throw new InviteDeniedByRule({
				id: deniedBy.id,
				pattern: deniedBy.pattern,
				note: deniedBy.note
			});
		}

		if (!(await allInScope(tx, documentIds))) {
			throw new InviteRejected('not grantable: one or more documents are out of scope');
		}

		const [dueDays, scope, defaultTemplateId] = await readSettings(tx, [
			acceptanceDueDaysSetting,
			acceptanceScopeSetting,
			defaultTemplateSetting
		]);

		const requirements: RequirementChoice[] = (
			await proposeRequirements(tx, { documentIds, tiers, groupIds }, { defaultTemplateId })
		).map((templateId) => ({ templateId, disposition: 'required' as const, reason: null }));

		const inert = requirements.length > 0;

		const { grantId } = await createGrant(tx, {
			requesterId: person.id,
			requestId: null,
			documentIds,
			tiers,
			groupIds,
			termDays: input.termDays,
			expiresAt: inert ? null : new Date(Date.now() + input.termDays * 86_400_000),
			acceptanceDueAt: inert ? new Date(Date.now() + dueDays * 86_400_000) : null
		});

		await recordRequirements(tx, grantId, requirements, input.staffUserId, {
			locales: config.locales
		});

		const { token } = await issueMagicLink(tx, {
			purpose: 'sign_in',
			requesterId: person.id,
			ttlMinutes: config.magicLinkTtlMinutes
		});

		// No email, name or company: erasure cannot reach `meta`.
		await recordEvent(tx, {
			action: 'access_grant.invited',
			actor: { type: 'staff', id: input.staffUserId },
			subjectType: 'access_grant',
			subjectId: grantId,
			...input.origin,
			meta: {
				domain: domainOf(person.email),
				tiers,
				groupIds,
				termDays: input.termDays,
				documentCount: documentIds.length,
				requirements: requirements.map((entry) => `${entry.templateId}:${entry.disposition}`),
				// The id, not the pattern or note: `meta` is published and never redacted.
				...(deniedBy ? { confirmedDenyRuleId: deniedBy.id } : {})
			}
		});

		// After the event above, which is why the term starts.
		const { activated } = await activateGrants(tx, person.id, {
			scope,
			locales: config.locales
		});
		for (const id of activated) {
			if (id === grantId) continue;
			await announceStartedGrant(tx, id, {
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes,
				locales: config.locales
			});
		}

		// An inert grant confers nothing yet, so its scope is counted instead.
		const documentCount = inert
			? await countGrantScope(tx, grantId)
			: await countGrantDocuments(tx, grantId, { locales: config.locales });

		await enqueueEmail(tx, {
			to: input.email.trim().toLowerCase(),
			template: 'invite',
			locale: input.locale,
			payload: {
				url: magicLinkUrl(config.baseUrl, input.locale, { token, purpose: 'sign_in' }),
				organization: (await getBranding(tx)).organizationName,
				documentCount,
				answerCount: await countGrantAnswerScope(tx, grantId),
				linkTtlMinutes: config.magicLinkTtlMinutes
			}
		});

		return { requesterId: person.id, grantId, inert, agreementCount: requirements.length };
	});
}

export type InviteRefusal = 'invalid' | 'deny' | 'scope' | 'no_default' | 'unrenderable' | 'failed';

export type InviteOutcome =
	| { email: string; status: 'invited' }
	| { email: string; status: 'refused'; reason: InviteRefusal; pattern?: string }
	| { email: string; status: 'skipped'; reason: InviteSkip };

/** Sequential, so a long list does not take the connection pool from other requests. */
export async function inviteRequesters(
	db: Db,
	invitees: readonly Invitee[],
	shared: Omit<InviteInput, keyof Invitee | 'confirmedDenyRuleId'>,
	/** Not counted against the hourly limit, so these must not be invited. */
	skipped: ReadonlyMap<string, InviteSkip> = new Map()
): Promise<InviteOutcome[]> {
	if (invitees.length > MAX_BULK_INVITES) {
		throw new InviteRejected(`too many addresses: at most ${MAX_BULK_INVITES} at a time`);
	}

	const outcomes: InviteOutcome[] = [];

	for (const invitee of invitees) {
		const { email } = invitee;
		if (!isInviteAddress(email)) {
			outcomes.push({ email, status: 'refused', reason: 'invalid' });
			continue;
		}

		const known = skipped.get(email);
		if (known) {
			outcomes.push({ email, status: 'skipped', reason: known });
			continue;
		}

		try {
			await inviteRequester(db, { ...shared, ...invitee, confirmedDenyRuleId: null });
			outcomes.push({ email, status: 'invited' });
		} catch (cause) {
			if (cause instanceof InviteSkipped) {
				outcomes.push({ email, status: 'skipped', reason: cause.reason });
			} else if (cause instanceof InviteDeniedByRule) {
				outcomes.push({ email, status: 'refused', reason: 'deny', pattern: cause.rule.pattern });
			} else if (cause instanceof InviteRejected) {
				outcomes.push({ email, status: 'refused', reason: 'scope' });
			} else if (cause instanceof DefaultTemplateMissing) {
				outcomes.push({ email, status: 'refused', reason: 'no_default' });
			} else if (cause instanceof RequirementNotRenderable) {
				outcomes.push({ email, status: 'refused', reason: 'unrenderable' });
			} else {
				console.error(cause);
				outcomes.push({ email, status: 'refused', reason: 'failed' });
			}
		}
	}

	return outcomes;
}
