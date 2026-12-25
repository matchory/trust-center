import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	InviteDeniedByRule,
	inviteRequester,
	inviteRequesters,
	InviteRejected,
	InviteSkipped,
	skippedInvitations
} from '../../src/lib/server/access/invite';
import { MAX_BULK_INVITES } from '../../src/lib/admin/invite-addresses';
import { lookupInvitees, searchInvitees } from '../../src/lib/server/access/invite-lookup';
import { createRule } from '../../src/lib/server/access/rules';
import { grantState } from '../../src/lib/server/access/grant-state';
import { mayDownload } from '../../src/lib/server/access/resolve';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGroup,
	accessRequest,
	accessRule,
	auditEvent,
	document as documentTable,
	documentCategory,
	magicLink,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester as requesterTable,
	requesterSession,
	staffUser
} from '../../src/lib/server/db/schema';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import {
	createRequesterSession,
	upsertRequester,
	validateRequesterSession
} from '../../src/lib/server/identity/requester';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { purgeRequester } from '../../src/lib/server/purge';
import { BY, seedAgreement, seedDocument, seedRequest, seedStaff } from '../setup/fixtures';
import { nullStorage } from '../helpers/auditsink';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { getBranding } from '../../src/lib/server/content/branding';
import { failingInsert } from '../helpers/failing-insert';

const LOCALES = ['de', 'en'];
const BASE_URL = 'https://trust.example';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;

let staffId: string;
let openDoc: string;
let gatedDoc: string;
let gatedGroup: string;
let plainGroup: string;
let templateId: string;
let versionId: string;
let sha256: string;

const emails: string[] = [];
const categories: string[] = [];
const ruleIds: string[] = [];

function invitation(overrides: Partial<Parameters<typeof inviteRequester>[1]> = {}) {
	// After the merge, so a test's own address is the one cleaned up.
	const input = {
		email: `invitee-${randomUUID()}@invited-${Date.now()}.example`,
		name: 'Ingrid Invitee',
		company: 'Invited GmbH',
		locale: 'de',
		documentIds: [openDoc],
		tiers: [],
		groupIds: [],
		termDays: 30,
		staffUserId: staffId,
		origin: {},
		...overrides
	};

	emails.push(input.email);
	return input;
}

async function grantRow(grantId: string) {
	const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId)).limit(1);
	return row!;
}

async function queuedSignInToken(email: string): Promise<string> {
	const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email)).limit(1);

	expect(row, 'no invitation was queued').toBeDefined();
	expect(row!.template).toBe('invite');

	const url = new URL(String((row!.payload as { url: string }).url));
	return url.searchParams.get('token')!;
}

beforeAll(async () => {
	useTestConfig({ BASE_URL, MAGIC_LINK_TTL_MINUTES: '60', NDA_ACCEPTANCE_DUE_DAYS: '14' });
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	cleanUpMail = await queuedMailCleanup(db);

	staffId = await seedStaff(db);

	const openSlug = `inv-open-${randomUUID().slice(0, 8)}`;
	const gatedSlug = `inv-gated-${randomUUID().slice(0, 8)}`;
	openDoc = await seedDocument(db, { slug: openSlug, tier: 'request' });
	gatedDoc = await seedDocument(db, { slug: gatedSlug, tier: 'request' });
	categories.push(`cat-${openSlug}`, `cat-${gatedSlug}`);

	({ templateId, versionId, sha256 } = await seedAgreement(db, {
		slug: `inv-nda-${randomUUID().slice(0, 8)}`,
		locales: LOCALES
	}));

	// Not the `nda` tier: it needs a `setting` row that other files delete.
	gatedGroup = await createGroup(
		db,
		{
			slug: `inv-grp-${randomUUID().slice(0, 8)}`,
			position: 0,
			ndaTemplateId: templateId
		},
		BY
	);
	await setDocumentGroups(db, gatedDoc, [gatedGroup]);

	plainGroup = await createGroup(
		db,
		{
			slug: `inv-plain-${randomUUID().slice(0, 8)}`,
			position: 0,
			ndaTemplateId: null
		},
		BY
	);
	await setDocumentGroups(db, openDoc, [plainGroup]);
});

afterAll(async () => {
	await cleanUpMail();
	// Grants before groups, acceptances before versions, groups before templates: all RESTRICT.
	const ids = await db
		.select({ id: requesterTable.id })
		.from(requesterTable)
		.where(inArray(requesterTable.email, emails.length > 0 ? emails : ['']));

	const requesterIds = ids.map((row) => row.id);

	if (requesterIds.length > 0) {
		await db.delete(accessGrant).where(inArray(accessGrant.requesterId, requesterIds));
		await db.delete(accessRequest).where(inArray(accessRequest.requesterId, requesterIds));
		await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, requesterIds));
		await db.delete(requesterSession).where(inArray(requesterSession.requesterId, requesterIds));
		await db.delete(magicLink).where(inArray(magicLink.requesterId, requesterIds));
		await db.delete(requesterTable).where(inArray(requesterTable.id, requesterIds));
	}

	if (emails.length > 0) await db.delete(outboundEmail).where(inArray(outboundEmail.to, emails));

	if (ruleIds.length > 0) await db.delete(accessRule).where(inArray(accessRule.id, ruleIds));

	await db.delete(accessGroup).where(inArray(accessGroup.id, [gatedGroup, plainGroup]));
	await db.delete(documentTable).where(inArray(documentTable.id, [openDoc, gatedDoc]));
	await db.delete(documentCategory).where(inArray(documentCategory.slug, categories));
	await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.id, versionId));
	await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
	await db.delete(staffUser).where(eq(staffUser.id, staffId));

	await close();
});

describe('inviteRequester', () => {
	it('mints a grant with no request behind it', async () => {
		const input = invitation();
		const { grantId, requesterId, inert } = await inviteRequester(db, input);

		const row = await grantRow(grantId);

		expect(row.requestId).toBeNull();
		expect(row.requesterId).toBe(requesterId);
		expect(inert).toBe(false);
		expect(grantState(row, new Date())).toBe('active');
		expect(row.termDays).toBe(30);
	});

	it('invites an address anew when its earlier holder is erased at the same moment', async () => {
		const input = invitation();
		const erased = await upsertRequester(db, { ...input, name: 'Earlier Holder' });
		let pending: ReturnType<typeof inviteRequester>;
		await db.transaction(async (tx) => {
			// What an erasure does first.
			await tx
				.select({ id: requesterTable.id })
				.from(requesterTable)
				.where(eq(requesterTable.id, erased.id))
				.for('update');
			pending = inviteRequester(db, input);
			await new Promise((resolve) => setTimeout(resolve, 300));
			await purgeRequester(tx, {
				requesterId: erased.id,
				staffUserId: staffId,
				ip: null,
				storage: nullStorage
			});
		});

		const { requesterId } = await pending!;
		const [erasedNow] = await db
			.select()
			.from(requesterTable)
			.where(eq(requesterTable.id, erased.id));
		emails.push(erasedNow!.email);
		expect(erasedNow!.purgedAt).not.toBeNull();
		expect(requesterId).not.toBe(erased.id);
		expect(await db.$count(accessGrant, eq(accessGrant.requesterId, erased.id))).toBe(0);
	});

	it('queues the invitation as mail rather than sending it', async () => {
		const input = invitation();
		await inviteRequester(db, input);

		const [row] = await db
			.select()
			.from(outboundEmail)
			.where(eq(outboundEmail.to, input.email))
			.limit(1);

		expect(row!.status).toBe('pending');
		expect(row!.template).toBe('invite');
		expect(row!.locale).toBe('de');

		const payload = row!.payload as Record<string, unknown>;
		expect(String(payload.url)).toContain(`${BASE_URL}/de/access/verify`);
		expect(payload.organization).toBe((await getBranding(db)).organizationName);
		expect(payload.documentCount).toBe(1);
		expect(payload.linkTtlMinutes).toBe(60);
		expect(JSON.stringify(payload)).not.toContain('Ingrid');
	});

	it('counts what a live invitation confers rather than the documents it named', async () => {
		const input = invitation({ documentIds: [], groupIds: [plainGroup] });
		const { inert } = await inviteRequester(db, input);
		expect(inert).toBe(false);

		const [row] = await db
			.select()
			.from(outboundEmail)
			.where(eq(outboundEmail.to, input.email))
			.limit(1);

		expect(Number((row!.payload as { documentCount: number }).documentCount)).toBe(1);
	});

	it('records the invite against the grant, with no personal data in meta', async () => {
		const input = invitation({ tiers: ['request'], groupIds: [] });
		const { grantId } = await inviteRequester(db, input);

		const [event] = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.subjectId, grantId), eq(auditEvent.action, 'access_grant.invited')))
			.limit(1);

		expect(event, 'the invite recorded no audit event').toBeDefined();
		expect(event!.subjectType).toBe('access_grant');
		expect(event!.actorType).toBe('staff');
		expect(event!.actorId).toBe(staffId);

		// Personal data may reach `audit_event` only in the columns a purge can clear, never in `meta`.
		const meta = event!.meta as Record<string, unknown>;
		expect(Object.keys(meta).sort()).toEqual(
			['documentCount', 'domain', 'groupIds', 'requirements', 'termDays', 'tiers'].sort()
		);

		const published = JSON.stringify(meta).toLowerCase();
		expect(published).not.toContain(input.email);
		expect(published).not.toContain('ingrid');
		expect(published).not.toContain('invited gmbh');
		expect(meta.domain).toBe(input.email.split('@')[1]);
	});

	it('refuses an invitation that grants nothing', async () => {
		await expect(
			inviteRequester(db, invitation({ documentIds: [], tiers: [], groupIds: [] }))
		).rejects.toThrow(InviteRejected);
	});

	it('refuses a document this phase cannot gate', async () => {
		const slug = `inv-draft-${randomUUID().slice(0, 8)}`;
		const draft = await seedDocument(db, { slug, tier: 'request', status: 'draft' });
		categories.push(`cat-${slug}`);

		await expect(inviteRequester(db, invitation({ documentIds: [draft] }))).rejects.toThrow(
			InviteRejected
		);

		await db.delete(documentTable).where(eq(documentTable.id, draft));
	});

	it('keeps what a returning prospect declared themselves', async () => {
		const input = invitation();
		const { requesterId, grantId } = await inviteRequester(db, input);

		await db
			.update(requesterTable)
			.set({ name: 'Self Declared', company: 'Self GmbH' })
			.where(eq(requesterTable.id, requesterId));
		// Revoked, or the second invitation is skipped as already held.
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

		const second = await inviteRequester(db, {
			...input,
			name: 'Operator Typo',
			company: 'Typo AG'
		});

		expect(second.requesterId).toBe(requesterId);

		const [row] = await db
			.select()
			.from(requesterTable)
			.where(eq(requesterTable.id, requesterId))
			.limit(1);

		expect(row!.name).toBe('Self Declared');
		expect(row!.company).toBe('Self GmbH');
	});
});

describe('an invitation whose scope carries an agreement', () => {
	it('tells the invitee how many documents the scope names, not how many the form listed', async () => {
		const input = invitation({ documentIds: [], groupIds: [gatedGroup] });
		const { inert } = await inviteRequester(db, input);
		expect(inert).toBe(true);

		const [row] = await db
			.select()
			.from(outboundEmail)
			.where(eq(outboundEmail.to, input.email))
			.limit(1);

		expect(Number((row!.payload as { documentCount: number }).documentCount)).toBe(1);
	});

	it('mints an inert grant and hands nothing over until the link is followed and the agreement accepted', async () => {
		const input = invitation({ documentIds: [], groupIds: [gatedGroup] });
		const { grantId, requesterId, inert, agreementCount } = await inviteRequester(db, input);

		expect(inert).toBe(true);
		expect(agreementCount).toBe(1);

		const row = await grantRow(grantId);
		expect(row.requestId).toBeNull();
		expect(row.expiresAt).toBeNull();
		expect(row.acceptanceDueAt).not.toBeNull();
		expect(grantState(row, new Date())).toBe('pending_acceptance');
		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(false);

		const sessions = await db
			.select()
			.from(requesterSession)
			.where(eq(requesterSession.requesterId, requesterId));
		expect(sessions).toHaveLength(0);

		const token = await queuedSignInToken(input.email);

		const signedIn = await consumeSignInLink(db, { token, ip: null, ua: null });
		expect(signedIn?.requesterId).toBe(requesterId);

		const { token: sessionToken } = await createRequesterSession(db, {
			requesterId,
			ttlHours: 1
		});
		expect((await validateRequesterSession(db, sessionToken))?.requester.id).toBe(requesterId);

		expect(await consumeSignInLink(db, { token, ip: null, ua: null })).toBeNull();

		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(false);

		await recordAcceptance(db, {
			requesterId,
			versionId,
			typedName: 'Ingrid Invitee',
			sha256,
			ip: null,
			ua: null,
			locales: LOCALES
		});
		await activateGrants(db, requesterId, { scope: 'person', locales: LOCALES });

		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(true);

		const activated = await grantRow(grantId);
		expect(activated.expiresAt).not.toBeNull();
		expect(grantState(activated, new Date())).toBe('active');
	});

	it('activates immediately for an invitee who already holds the acceptance', async () => {
		const first = invitation({ documentIds: [], groupIds: [gatedGroup] });
		const { requesterId, grantId: firstGrant } = await inviteRequester(db, first);
		// Revoked, or the second invitation is skipped as already held.
		await db
			.update(accessGrant)
			.set({ revokedAt: new Date() })
			.where(eq(accessGrant.id, firstGrant));

		await recordAcceptance(db, {
			requesterId,
			versionId,
			typedName: 'Ingrid Invitee',
			sha256,
			ip: null,
			ua: null,
			locales: LOCALES
		});

		const { grantId, inert } = await inviteRequester(db, {
			...first,
			documentIds: [],
			groupIds: [gatedGroup]
		});

		expect(inert).toBe(true);
		expect((await grantRow(grantId)).expiresAt).not.toBeNull();
		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(true);

		const log = await db
			.select({ action: auditEvent.action })
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, grantId))
			.orderBy(auditEvent.seq);
		expect(log.map((event) => event.action)).toEqual([
			'access_grant.invited',
			'access_grant.activated'
		]);
	});
});

describe('an invitation to a domain a deny rule covers', () => {
	async function denyRule() {
		const base = `denied-${randomUUID().slice(0, 8)}.example`;
		const id = await createRule(
			db,
			{
				pattern: `*.${base}`,
				action: 'deny',
				tiers: [],
				priority: 10,
				requiredLabelId: null,
				note: 'Competitor — do not send documents'
			},
			BY
		);
		ruleIds.push(id);

		return { id, base, pattern: `*.${base}` };
	}

	it('refuses an unconfirmed invitation and writes nothing', async () => {
		const rule = await denyRule();
		const input = invitation({ email: `invitee-${randomUUID().slice(0, 8)}@sub.${rule.base}` });

		const refusal = await inviteRequester(db, input).catch((cause: unknown) => cause);

		expect(refusal).toBeInstanceOf(InviteDeniedByRule);
		expect((refusal as InviteDeniedByRule).rule.id).toBe(rule.id);
		expect((refusal as InviteDeniedByRule).rule.pattern).toBe(rule.pattern);
		expect((refusal as InviteDeniedByRule).rule.note).toBe('Competitor — do not send documents');

		const requesters = await db
			.select()
			.from(requesterTable)
			.where(eq(requesterTable.email, input.email));
		expect(requesters).toHaveLength(0);

		const queued = await db.select().from(outboundEmail).where(eq(outboundEmail.to, input.email));
		expect(queued).toHaveLength(0);
	});

	it('sends a confirmed invitation and records which rule was confirmed past', async () => {
		const rule = await denyRule();
		const input = invitation({
			email: `invitee-${randomUUID().slice(0, 8)}@sub.${rule.base}`,
			confirmedDenyRuleId: rule.id
		});

		const { grantId } = await inviteRequester(db, input);
		expect((await grantRow(grantId)).requestId).toBeNull();

		const [event] = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.subjectId, grantId), eq(auditEvent.action, 'access_grant.invited')))
			.limit(1);

		const meta = event!.meta as Record<string, unknown>;
		expect(meta.confirmedDenyRuleId).toBe(rule.id);
		expect(JSON.stringify(meta)).not.toContain('Competitor');
		expect(JSON.stringify(meta).toLowerCase()).not.toContain(input.email);
	});

	it('refuses a confirmation given for a different rule', async () => {
		const rule = await denyRule();
		const other = await denyRule();
		const input = invitation({
			email: `invitee-${randomUUID().slice(0, 8)}@sub.${rule.base}`,
			confirmedDenyRuleId: other.id
		});

		await expect(inviteRequester(db, input)).rejects.toThrow(InviteDeniedByRule);
	});

	it('does not warn for a bare domain under a wildcard rule', async () => {
		const rule = await denyRule();

		const input = invitation({ email: `invitee-${randomUUID().slice(0, 8)}@${rule.base}` });
		const { grantId } = await inviteRequester(db, input);

		const [event] = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.subjectId, grantId), eq(auditEvent.action, 'access_grant.invited')))
			.limit(1);

		expect((event!.meta as Record<string, unknown>).confirmedDenyRuleId).toBeUndefined();
	});

	it('does not warn for a rule that denies some other domain', async () => {
		await denyRule();

		const { grantId } = await inviteRequester(db, invitation());

		const [event] = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.subjectId, grantId), eq(auditEvent.action, 'access_grant.invited')))
			.limit(1);

		expect((event!.meta as Record<string, unknown>).confirmedDenyRuleId).toBeUndefined();
	});

	it('does not warn for a rule that reviews rather than denies', async () => {
		const base = `reviewed-${randomUUID().slice(0, 8)}.example`;
		ruleIds.push(
			await createRule(
				db,
				{
					pattern: `*.${base}`,
					action: 'review',
					tiers: [],
					priority: 10,
					requiredLabelId: null,
					note: null
				},
				BY
			)
		);

		const input = invitation({ email: `invitee-${randomUUID().slice(0, 8)}@sub.${base}` });
		await expect(inviteRequester(db, input)).resolves.toBeDefined();
	});
});

const bare = (...emails: string[]) => emails.map((email) => ({ email, name: '', company: '' }));

describe('inviteRequesters', () => {
	// `inviteRequesters` sets the address itself, so this one is taken off the cleanup list.
	function shared() {
		const input = invitation();
		emails.pop();
		return input;
	}

	function address(domain: string) {
		const email = `bulk-${randomUUID().slice(0, 8)}@${domain}`;
		emails.push(email);
		return email;
	}

	async function invitedEvents(grantIds: string[]) {
		return db
			.select()
			.from(auditEvent)
			.where(
				and(inArray(auditEvent.subjectId, grantIds), eq(auditEvent.action, 'access_grant.invited'))
			);
	}

	it('invites each address on its own: a grant, an event and a mail apiece', async () => {
		const stamp = randomUUID().slice(0, 8);
		const first = address(`one-${stamp}.example`);
		const second = address(`two-${stamp}.example`);

		const outcomes = await inviteRequesters(db, bare(first, second), shared());

		expect(outcomes).toEqual([
			{ email: first, status: 'invited' },
			{ email: second, status: 'invited' }
		]);

		const people = await db
			.select({ id: requesterTable.id, email: requesterTable.email })
			.from(requesterTable)
			.where(inArray(requesterTable.email, [first, second]));
		expect(people).toHaveLength(2);

		const grants = await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(
				inArray(
					accessGrant.requesterId,
					people.map((row) => row.id)
				)
			);
		expect(grants).toHaveLength(2);

		const events = await invitedEvents(grants.map((row) => row.id));
		expect(events).toHaveLength(2);
		expect(events.map((event) => (event.meta as { domain: string }).domain).sort()).toEqual(
			[`one-${stamp}.example`, `two-${stamp}.example`].sort()
		);

		const mail = await db
			.select({ to: outboundEmail.to, template: outboundEmail.template })
			.from(outboundEmail)
			.where(inArray(outboundEmail.to, [first, second]));
		expect(mail.map((row) => row.template)).toEqual(['invite', 'invite']);
	});

	it('gives each invitee their own name and company, and keeps them out of the event', async () => {
		const stamp = randomUUID().slice(0, 8);
		const first = address(`named-${stamp}.example`);
		const second = address(`named-${stamp}.example`);

		const outcomes = await inviteRequesters(
			db,
			[
				{ email: first, name: 'Ada Lovelace', company: 'Analytical Ltd' },
				{ email: second, name: '', company: 'Engine GmbH' }
			],
			shared()
		);
		expect(outcomes.map((outcome) => outcome.status)).toEqual(['invited', 'invited']);

		const people = await db
			.select({
				id: requesterTable.id,
				email: requesterTable.email,
				name: requesterTable.name,
				company: requesterTable.company
			})
			.from(requesterTable)
			.where(inArray(requesterTable.email, [first, second]));
		expect(Object.fromEntries(people.map((row) => [row.email, [row.name, row.company]]))).toEqual({
			[first]: ['Ada Lovelace', 'Analytical Ltd'],
			[second]: ['', 'Engine GmbH']
		});

		const grants = await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(
				inArray(
					accessGrant.requesterId,
					people.map((row) => row.id)
				)
			);
		const meta = JSON.stringify(
			(await invitedEvents(grants.map((row) => row.id))).map((e) => e.meta)
		);
		for (const personal of ['Ada Lovelace', 'Analytical Ltd', 'Engine GmbH', first, second]) {
			expect(meta).not.toContain(personal);
		}
	});

	it('refuses one address and invites the rest', async () => {
		const base = `bulk-denied-${randomUUID().slice(0, 8)}.example`;
		ruleIds.push(
			await createRule(
				db,
				{
					pattern: `*.${base}`,
					action: 'deny',
					tiers: [],
					priority: 10,
					requiredLabelId: null,
					note: null
				},
				BY
			)
		);

		const fine = address(`bulk-fine-${randomUUID().slice(0, 8)}.example`);
		const denied = address(`sub.${base}`);

		const outcomes = await inviteRequesters(db, bare('not-an-address', denied, fine), shared());

		expect(outcomes).toEqual([
			{ email: 'not-an-address', status: 'refused', reason: 'invalid' },
			{ email: denied, status: 'refused', reason: 'deny', pattern: `*.${base}` },
			{ email: fine, status: 'invited' }
		]);

		const people = await db
			.select({ email: requesterTable.email })
			.from(requesterTable)
			.where(inArray(requesterTable.email, [denied, fine]));
		expect(people.map((row) => row.email)).toEqual([fine]);

		const queued = await db
			.select({ to: outboundEmail.to })
			.from(outboundEmail)
			.where(inArray(outboundEmail.to, [denied, fine]));
		expect(queued.map((row) => row.to)).toEqual([fine]);
	});

	it('reports a scope nobody can be given on every address, and invites nobody', async () => {
		const only = address(`bulk-empty-${randomUUID().slice(0, 8)}.example`);

		const outcomes = await inviteRequesters(db, bare(only), {
			...shared(),
			documentIds: [],
			tiers: [],
			groupIds: []
		});

		expect(outcomes).toEqual([{ email: only, status: 'refused', reason: 'scope' }]);
	});

	it('refuses an address whose mail could not be queued, and leaves it nothing', async () => {
		const target = address(`bulk-nomail-${randomUUID().slice(0, 8)}.example`);

		const failing = failingInsert(db, outboundEmail);

		const outcomes = await inviteRequesters(failing, bare(target), shared());

		expect(outcomes).toEqual([{ email: target, status: 'refused', reason: 'failed' }]);

		const [person] = await db
			.select({ id: requesterTable.id })
			.from(requesterTable)
			.where(eq(requesterTable.email, target));
		expect(person).toBeUndefined();
		expect(await db.select().from(outboundEmail).where(eq(outboundEmail.to, target))).toHaveLength(
			0
		);
	});

	it('refuses an address longer than an address can be', async () => {
		const domain = `${Array.from({ length: 120 }, () => 'a').join('.')}.bulk-long.example`;
		const tooLong = `someone@${domain}`.padStart(255, 'x');
		const fine = address(`bulk-short-${randomUUID().slice(0, 8)}.example`);

		const outcomes = await inviteRequesters(db, bare(tooLong, fine), {
			...shared(),
			documentIds: [],
			tiers: [],
			groupIds: []
		});

		// The empty scope refuses the address that passed the length check.
		expect(outcomes).toEqual([
			{ email: tooLong, status: 'refused', reason: 'invalid' },
			{ email: fine, status: 'refused', reason: 'scope' }
		]);
	});

	it(`refuses more than ${MAX_BULK_INVITES} addresses before inviting any`, async () => {
		const domain = `bulk-many-${randomUUID().slice(0, 8)}.example`;
		const many = Array.from({ length: MAX_BULK_INVITES + 1 }, () => address(domain));

		await expect(inviteRequesters(db, bare(...many), shared())).rejects.toThrow(InviteRejected);

		const people = await db
			.select({ id: requesterTable.id })
			.from(requesterTable)
			.where(inArray(requesterTable.email, many));
		expect(people).toHaveLength(0);
	});
});

describe('an address that already holds access or has asked for it', () => {
	async function written(requesterId: string, email: string) {
		const grants = await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(eq(accessGrant.requesterId, requesterId));
		const mail = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
		const events = await db
			.select()
			.from(auditEvent)
			.where(
				and(
					inArray(auditEvent.subjectId, grants.length > 0 ? grants.map((row) => row.id) : ['']),
					eq(auditEvent.action, 'access_grant.invited')
				)
			);
		return { grants: grants.length, mail: mail.length, events: events.length };
	}

	it('skips an address holding a live grant, and writes nothing for it', async () => {
		const input = invitation();
		const { requesterId } = await inviteRequester(db, input);
		const before = await written(requesterId, input.email);
		expect(before).toEqual({ grants: 1, mail: 1, events: 1 });

		await expect(inviteRequester(db, input)).rejects.toThrow(InviteSkipped);
		await expect(inviteRequester(db, input)).rejects.toMatchObject({ reason: 'holds_grant' });

		const outcomes = await inviteRequesters(db, bare(input.email), input);
		expect(outcomes).toEqual([{ email: input.email, status: 'skipped', reason: 'holds_grant' }]);

		expect(await written(requesterId, input.email)).toEqual(before);
	});

	it('counts a grant still waiting on its agreement as held', async () => {
		const input = invitation({ documentIds: [], groupIds: [gatedGroup] });
		const { inert } = await inviteRequester(db, input);
		expect(inert).toBe(true);

		await expect(inviteRequester(db, input)).rejects.toMatchObject({ reason: 'holds_grant' });
	});

	it('skips an address with a request waiting for a decision', async () => {
		const input = invitation();
		const [person] = await db
			.insert(requesterTable)
			.values({
				email: input.email,
				name: 'Asked Already',
				company: 'Asked GmbH',
				companyDomain: input.email.split('@')[1]!,
				locale: 'de'
			})
			.returning({ id: requesterTable.id });

		for (const status of ['pending', 'info_requested']) {
			const requestId = await seedRequest(db, { requesterId: person!.id, status });

			const outcomes = await inviteRequesters(db, bare(input.email), input);
			expect(outcomes).toEqual([{ email: input.email, status: 'skipped', reason: 'open_request' }]);

			await db.delete(accessRequest).where(eq(accessRequest.id, requestId));
		}

		expect(await written(person!.id, input.email)).toEqual({ grants: 0, mail: 0, events: 0 });
	});

	it('invites again once the earlier grant is revoked or the request decided', async () => {
		const input = invitation();
		const { requesterId, grantId } = await inviteRequester(db, input);
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));
		await seedRequest(db, { requesterId, status: 'denied' });

		const outcomes = await inviteRequesters(db, bare(input.email), input);
		expect(outcomes).toEqual([{ email: input.email, status: 'invited' }]);
	});

	it('lets only one of two concurrent invitations to the same address through', async () => {
		const input = invitation();

		const settled = await Promise.allSettled([
			inviteRequester(db, input),
			inviteRequester(db, input)
		]);

		expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		const refused = settled.find((result) => result.status === 'rejected');
		expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(InviteSkipped);

		const [person] = await db
			.select({ id: requesterTable.id })
			.from(requesterTable)
			.where(eq(requesterTable.email, input.email));
		expect((await written(person!.id, input.email)).grants).toBe(1);
	});

	it('answers which of several addresses would be skipped, for the hourly count', async () => {
		const held = invitation();
		await inviteRequester(db, held);
		const fresh = invitation().email;

		const skipped = await skippedInvitations(db, [held.email.toUpperCase(), fresh]);
		expect(skipped).toEqual(new Map([[held.email.toUpperCase(), 'holds_grant']]));
	});
});

describe('the invitation form’s lookups', () => {
	const person = (email: string, name: string, company: string, purged = false) => {
		emails.push(email);
		return {
			email,
			name,
			company,
			companyDomain: email.split('@')[1]!,
			locale: 'de',
			...(purged ? { purgedAt: new Date() } : {})
		};
	};

	it('finds known people by address or name, but never a purged one', async () => {
		const stamp = randomUUID().slice(0, 8);
		await db
			.insert(requesterTable)
			.values([
				person(`ada-${stamp}@search-${stamp}.example`, `Ada ${stamp} Lovelace`, 'Engines Ltd'),
				person(`gone-${stamp}@search-${stamp}.example`, `Gone ${stamp}`, 'Gone KG', true)
			]);

		expect((await searchInvitees(db, `${stamp} lovelace`)).map((row) => row.email)).toEqual([
			`ada-${stamp}@search-${stamp}.example`
		]);
		expect((await searchInvitees(db, `ada-${stamp}`)).map((row) => row.name)).toEqual([
			`Ada ${stamp} Lovelace`
		]);
		expect(await searchInvitees(db, `gone-${stamp}`)).toEqual([]);
		expect(
			await searchInvitees(db, `search-${stamp}`, [`ADA-${stamp}@search-${stamp}.example`])
		).toEqual([]);
		expect(await searchInvitees(db, '%%')).toEqual([]);
		expect(await searchInvitees(db, 'a')).toEqual([]);
	});

	it('names a known person, and a company only for a domain a rule says is one', async () => {
		const stamp = randomUUID().slice(0, 8);
		const ruled = `ruled-${stamp}.example`;
		const unruled = `unruled-${stamp}.example`;
		ruleIds.push(
			await createRule(
				db,
				{
					pattern: ruled,
					action: 'auto_approve',
					tiers: [],
					priority: 10,
					requiredLabelId: null,
					note: null
				},
				BY
			)
		);
		await db
			.insert(requesterTable)
			.values([
				person(`a@${ruled}`, 'A', 'Ruled GmbH'),
				person(`b@${ruled}`, 'B', 'Ruled GmbH'),
				person(`c@${ruled}`, 'C', 'Other Name'),
				person(`only@${unruled}`, 'Only', 'Only Person Ltd')
			]);

		expect(await lookupInvitees(db, [`A@${ruled}`, `new@${ruled}`, `new@${unruled}`])).toEqual([
			{
				email: `a@${ruled}`,
				known: { email: `a@${ruled}`, name: 'A', company: 'Ruled GmbH' },
				company: 'Ruled GmbH'
			},
			{ email: `new@${ruled}`, known: null, company: 'Ruled GmbH' },
			{ email: `new@${unruled}`, known: null, company: null }
		]);
	});
});
