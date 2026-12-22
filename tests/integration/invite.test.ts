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
} from '../../src/lib/server/access/requests';
import { MAX_BULK_INVITES } from '../../src/lib/admin/invite-addresses';
import { lookupInvitees, searchInvitees } from '../../src/lib/server/access/invite-lookup';
import { createRule } from '../../src/lib/server/access/rules';
import { grantState, mayDownload } from '../../src/lib/server/access/grants';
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
	validateRequesterSession
} from '../../src/lib/server/identity/requester';
import { activateGrants } from '../../src/lib/server/nda/activation';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { seedAgreement, seedDocument, seedRequest, seedStaff } from '../setup/fixtures';

const LOCALES = ['de', 'en'];
const BASE_URL = 'https://trust.example';

let db: Db;
let close: () => Promise<void>;

let staffId: string;
/** A `request`-tier document nothing gates. */
let openDoc: string;
/** A `request`-tier document whose group carries an agreement. */
let gatedDoc: string;
let gatedGroup: string;
/** A group carrying no agreement, holding `openDoc`. */
let plainGroup: string;
let templateId: string;
let versionId: string;
let sha256: string;

/**
 * Every row this file created, so the cleanup is scoped to them. The suite
 * shares one database and vitest orders files by size, so a table-wide sweep
 * here turns this file's leftovers into another file's failure.
 */
const emails: string[] = [];
const categories: string[] = [];
const ruleIds: string[] = [];

/** The shape every test varies from: one open document, one term, no groups. */
function invitation(overrides: Partial<Parameters<typeof inviteRequester>[1]> = {}) {
	// Pushed after the overrides are merged, not before: a test that names its
	// own address (the deny-rule cases all do) would otherwise leave the row it
	// created out of the cleanup and register one that never existed.
	const input = {
		email: `invitee-${randomUUID()}@invited-${Date.now()}.example`,
		name: 'Ingrid Invitee',
		company: 'Invited GmbH',
		locale: 'de',
		documentIds: [openDoc],
		tiers: [],
		groupIds: [],
		termDays: 30,
		acceptanceDueDays: 14,
		staffUserId: staffId,
		locales: LOCALES,
		acceptanceScope: 'person' as const,
		defaultTemplateId: null,
		linkTtlMinutes: 60,
		baseUrl: BASE_URL,
		organizationName: 'Acme GmbH',
		ip: null,
		ua: null,
		...overrides
	};

	emails.push(input.email);
	return input;
}

async function grantRow(grantId: string) {
	const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId)).limit(1);
	return row!;
}

/** The token the queued invitation actually carries — the only copy that exists. */
async function queuedSignInToken(email: string): Promise<string> {
	const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email)).limit(1);

	expect(row, 'no invitation was queued').toBeDefined();
	expect(row!.template).toBe('invite');

	const url = new URL(String((row!.payload as { url: string }).url));
	return url.searchParams.get('token')!;
}

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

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

	// The gate is a group carrying an agreement rather than the `nda` tier: that
	// one needs `nda.default_template_id`, and `setting` is a global row other
	// files in this suite delete wholesale.
	gatedGroup = await createGroup(db, {
		slug: `inv-grp-${randomUUID().slice(0, 8)}`,
		position: 0,
		ndaTemplateId: templateId
	});
	await setDocumentGroups(db, gatedDoc, [gatedGroup]);

	// Carries no agreement, so an invitation scoped to it stays live — which is
	// what makes the grant-derived document count observable at all. A group
	// scope names no documents, so the count cannot come from the form.
	plainGroup = await createGroup(db, {
		slug: `inv-plain-${randomUUID().slice(0, 8)}`,
		position: 0,
		ndaTemplateId: null
	});
	await setDocumentGroups(db, openDoc, [plainGroup]);
});

afterAll(async () => {
	// Children before parents, and grants before the group their scope names:
	// `access_grant_group.group_id` is ON DELETE RESTRICT, and
	// `nda_acceptance.version_id` and `access_group.nda_template_id` both are
	// too. `audit_event` is append-only and is deliberately not swept.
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

	// Before any label a rule could point at — `access_rule.required_label_id`
	// is RESTRICT. This file writes no labels, so there is nothing to order
	// against yet; the delete stays here so that adding one cannot get it wrong.
	// `access_rule_tier` cascades.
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

		// The point of the whole feature: a grant answering no request. Nothing
		// wrote `access_request`, so `source = 'invite'` stays unwritten.
		expect(row.requestId).toBeNull();
		expect(row.requesterId).toBe(requesterId);
		expect(inert).toBe(false);
		expect(grantState(row, new Date())).toBe('active');
		expect(row.termDays).toBe(30);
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
		// Its own template, not the bare `sign_in` mail: an invitation is the one
		// message here that arrives from an organisation the reader never
		// contacted, and a link with no sender reads as phishing.
		expect(row!.template).toBe('invite');
		// The requester's locale, not the operator's.
		expect(row!.locale).toBe('de');

		const payload = row!.payload as Record<string, unknown>;
		expect(String(payload.url)).toContain(`${BASE_URL}/de/access/verify`);
		expect(payload.organization).toBe('Acme GmbH');
		// What the invitation actually covers, and how long the link lasts —
		// the two facts `sign_in` cannot carry.
		expect(payload.documentCount).toBe(1);
		expect(payload.linkTtlMinutes).toBe(60);
		// Nothing about the operator who sent it, and no document titles.
		expect(JSON.stringify(payload)).not.toContain('Ingrid');
	});

	it('counts what a live invitation confers rather than the documents it named', async () => {
		// A group or a tier names no documents at all, so `documentIds.length`
		// would tell the invitee they have nothing. The count is asked of the
		// grant, exactly as the approval mail's is.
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
		// The staff member asserted the address; they are the actor.
		expect(event!.actorType).toBe('staff');
		expect(event!.actorId).toBe(staffId);

		// The invariant, stated as an assertion rather than as a convention:
		// requester personal data reaches `audit_event` only through `ip`, `ua`
		// and `actor_id`, because those three are the only columns
		// `purgeRequester` may clear. An address in `meta` would survive erasure.
		const meta = event!.meta as Record<string, unknown>;
		expect(Object.keys(meta).sort()).toEqual(
			['documentCount', 'domain', 'groupIds', 'requirements', 'termDays', 'tiers'].sort()
		);

		const published = JSON.stringify(meta).toLowerCase();
		expect(published).not.toContain(input.email);
		expect(published).not.toContain('ingrid');
		expect(published).not.toContain('invited gmbh');
		// The domain is the company's, which is what rules match on — the same
		// line the staff decision event draws.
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
		// Revoked, or the second invitation would be skipped as one the person
		// already holds.
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

		// A second invitation to the same address must not overwrite the identity
		// the person gave at their own verification with what an operator typed.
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
		// Inert, so nothing is conferred yet and the live count is 0; and a group
		// names no documents, so the form's own list is empty too. Either would
		// put "0 document(s)" in the first mail a prospect ever gets.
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
		// Inert: no clock, a deadline instead. The agreement gates an invite
		// exactly as it gates a staff approval.
		expect(row.expiresAt).toBeNull();
		expect(row.acceptanceDueAt).not.toBeNull();
		expect(grantState(row, new Date())).toBe('pending_acceptance');
		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(false);

		// No session exists yet. This is the property that replaces verification:
		// a staff member asserted the address, so the requester row exists before
		// anybody proved control of the mailbox — and no access is reachable,
		// because a requester session only ever comes from consuming the link.
		const sessions = await db
			.select()
			.from(requesterSession)
			.where(eq(requesterSession.requesterId, requesterId));
		expect(sessions).toHaveLength(0);

		const token = await queuedSignInToken(input.email);

		// Following the link is what proves control of the mailbox, and it is the
		// only way to a session.
		const signedIn = await consumeSignInLink(db, { token, ip: null, ua: null });
		expect(signedIn?.requesterId).toBe(requesterId);

		const { token: sessionToken } = await createRequesterSession(db, {
			requesterId,
			ttlHours: 1
		});
		expect((await validateRequesterSession(db, sessionToken))?.requester.id).toBe(requesterId);

		// Single-use: the link is spent, so a leaked copy is not a second session.
		expect(await consumeSignInLink(db, { token, ip: null, ua: null })).toBeNull();

		// A session is not access. The agreement is still outstanding.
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
		// §9.9's return-visit fast path, reached from the invite side: the
		// acceptance already exists, so the grant has nothing to wait on.
		const first = invitation({ documentIds: [], groupIds: [gatedGroup] });
		const { requesterId, grantId: firstGrant } = await inviteRequester(db, first);
		// The first invitation is waiting on this acceptance, so it is live and a
		// second would be skipped; a person returning after it was revoked is the
		// case the fast path serves.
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

		// Still minted inert — the requirement is recorded either way — but
		// activated in the same transaction.
		expect(inert).toBe(true);
		expect((await grantRow(grantId)).expiresAt).not.toBeNull();
		expect(await mayDownload(db, requesterId, gatedDoc, { locales: LOCALES })).toBe(true);

		// The cause first: a log that starts the term before the grant exists
		// reads as if something else had started it.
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
	/** A unique wildcard `deny` rule, and the domain family it covers. */
	async function denyRule() {
		const base = `denied-${randomUUID().slice(0, 8)}.example`;
		const id = await createRule(db, {
			pattern: `*.${base}`,
			action: 'deny',
			tiers: [],
			priority: 10,
			requiredLabelId: null,
			note: 'Competitor — do not send documents'
		});
		ruleIds.push(id);

		return { id, base, pattern: `*.${base}` };
	}

	it('refuses an unconfirmed invitation and writes nothing', async () => {
		const rule = await denyRule();
		const input = invitation({ email: `invitee-${randomUUID().slice(0, 8)}@sub.${rule.base}` });

		// Rules route submissions to a human and the inviting operator is that
		// human — but they must not walk past a colleague's block unaware of it,
		// so the first attempt is refused and names the rule.
		const refusal = await inviteRequester(db, input).catch((cause: unknown) => cause);

		expect(refusal).toBeInstanceOf(InviteDeniedByRule);
		expect((refusal as InviteDeniedByRule).rule.id).toBe(rule.id);
		expect((refusal as InviteDeniedByRule).rule.pattern).toBe(rule.pattern);
		// The note is operator free text. It reaches the screen the operator is
		// already on and nowhere else — never `meta`, never the mail.
		expect((refusal as InviteDeniedByRule).rule.note).toBe('Competitor — do not send documents');

		// The whole transaction rolled back: no grant, no requester, no mail.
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
		// The rule's id, not a bare boolean: the audit log has to name *which*
		// colleague's block was overridden. And still no personal data — the note
		// and the address are both absent from a column nothing can redact.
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

		// A confirmation is for one block. Carrying the id rather than a boolean
		// is what stops one an operator ticked for a rule they read from clearing
		// a different rule somebody wrote in the meantime.
		await expect(inviteRequester(db, input)).rejects.toThrow(InviteDeniedByRule);
	});

	it('does not warn for a bare domain under a wildcard rule', async () => {
		const rule = await denyRule();

		// CLAUDE.md, and the rule engine's own rule: `acme.example` and
		// `*.acme.example` are different patterns and neither implies the other.
		// The matching here has to agree with what a submission would have got,
		// which is why it goes through `decideFromRules` rather than a comparison
		// of its own.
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
		// Only a block needs confirming. A `review` rule asks for a human, and
		// the operator typing the address is one.
		const base = `reviewed-${randomUUID().slice(0, 8)}.example`;
		ruleIds.push(
			await createRule(db, {
				pattern: `*.${base}`,
				action: 'review',
				tiers: [],
				priority: 10,
				requiredLabelId: null,
				note: null
			})
		);

		const input = invitation({ email: `invitee-${randomUUID().slice(0, 8)}@sub.${base}` });
		await expect(inviteRequester(db, input)).resolves.toBeDefined();
	});
});

/** Invitees with only an address, as a pasted list gives them. */
const bare = (...emails: string[]) => emails.map((email) => ({ email, name: '', company: '' }));

describe('inviteRequesters', () => {
	/**
	 * `invitation()` as the shared half of a bulk invitation. Its address and
	 * name are dead weight here — `inviteRequesters` sets both per address — so
	 * its address is taken back off the cleanup list, as no row will carry it.
	 */
	function shared() {
		const input = invitation();
		emails.pop();
		return input;
	}

	/** An address the cleanup knows about, at the given domain. */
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
			{ email: first, status: 'invited', mailQueued: true },
			{ email: second, status: 'invited', mailQueued: true }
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

		// Exactly what two single invitations would have written: one event per
		// grant, each carrying its own domain and no address.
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

		// §10: a name or company in `meta` could never be erased.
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
			await createRule(db, {
				pattern: `*.${base}`,
				action: 'deny',
				tiers: [],
				priority: 10,
				requiredLabelId: null,
				note: null
			})
		);

		const fine = address(`bulk-fine-${randomUUID().slice(0, 8)}.example`);
		const denied = address(`sub.${base}`);

		const outcomes = await inviteRequesters(db, bare('not-an-address', denied, fine), shared());

		// A deny rule is refused rather than confirmed past: one checkbox for a
		// whole paste would be a confirmation nobody read. The pattern is named so
		// the operator can find the rule, and the single form is where to confirm.
		expect(outcomes).toEqual([
			{ email: 'not-an-address', status: 'refused', reason: 'invalid' },
			{ email: denied, status: 'refused', reason: 'deny', pattern: `*.${base}` },
			{ email: fine, status: 'invited', mailQueued: true }
		]);

		// The refusal rolled back only itself.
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

	it('reports an address whose mail could not be queued as invited, not refused', async () => {
		const target = address(`bulk-nomail-${randomUUID().slice(0, 8)}.example`);

		// The queue insert fails after the invitation's transaction committed.
		// Only the outer handle's `insert` into `outbound_email` is refused: the
		// transaction runs on its own handle, so the grant, its event and the
		// link are written as usual.
		const failingQueue = new Proxy(db, {
			get(target, property, receiver) {
				const value = Reflect.get(target, property, receiver);
				if (property !== 'insert') return value;
				return (table: unknown) => {
					if (table === outboundEmail) throw new Error('queue unavailable');
					return (value as (table: unknown) => unknown).call(target, table);
				};
			}
		}) as Db;

		const outcomes = await inviteRequesters(failingQueue, bare(target), shared());

		expect(outcomes).toEqual([{ email: target, status: 'invited', mailQueued: false }]);

		const [person] = await db
			.select({ id: requesterTable.id })
			.from(requesterTable)
			.where(eq(requesterTable.email, target));
		const grants = await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(eq(accessGrant.requesterId, person!.id));
		expect(grants).toHaveLength(1);
		expect(await invitedEvents(grants.map((row) => row.id))).toHaveLength(1);
		expect(await db.select().from(outboundEmail).where(eq(outboundEmail.to, target))).toHaveLength(
			0
		);
	});

	it('refuses an address longer than an address can be', async () => {
		// 254 characters is the longest address a mailbox can have. The bound
		// also keeps anything that walks a domain label by label from being handed
		// an arbitrarily long one.
		const domain = `${Array.from({ length: 120 }, () => 'a').join('.')}.bulk-long.example`;
		const tooLong = `someone@${domain}`.padStart(255, 'x');
		const fine = address(`bulk-short-${randomUUID().slice(0, 8)}.example`);

		const outcomes = await inviteRequesters(db, bare(tooLong, fine), {
			...shared(),
			documentIds: [],
			tiers: [],
			groupIds: []
		});

		// The empty scope is what the address that passed is refused for, so the
		// two reasons tell the length check apart from everything after it.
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
	/** What an invitation writes, counted for one requester and one address. */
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
		expect(outcomes).toEqual([{ email: input.email, status: 'invited', mailQueued: true }]);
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
		// A chosen address leaves its place to the next match.
		expect(
			await searchInvitees(db, `search-${stamp}`, [`ADA-${stamp}@search-${stamp}.example`])
		).toEqual([]);
		// A wildcard typed is a character, and one letter is no search at all.
		expect(await searchInvitees(db, '%%')).toEqual([]);
		expect(await searchInvitees(db, 'a')).toEqual([]);
	});

	it('names a known person, and a company only for a domain a rule says is one', async () => {
		const stamp = randomUUID().slice(0, 8);
		const ruled = `ruled-${stamp}.example`;
		const unruled = `unruled-${stamp}.example`;
		ruleIds.push(
			await createRule(db, {
				pattern: ruled,
				action: 'auto_approve',
				tiers: [],
				priority: 10,
				requiredLabelId: null,
				note: null
			})
		);
		await db.insert(requesterTable).values([
			person(`a@${ruled}`, 'A', 'Ruled GmbH'),
			person(`b@${ruled}`, 'B', 'Ruled GmbH'),
			person(`c@${ruled}`, 'C', 'Other Name'),
			// One person on a domain nobody ruled on, as on a free-mail domain.
			person(`only@${unruled}`, 'Only', 'Only Person Ltd')
		]);

		// One question for the lot, answered in the order asked.
		expect(await lookupInvitees(db, [`A@${ruled}`, `new@${ruled}`, `new@${unruled}`])).toEqual([
			{
				email: `a@${ruled}`,
				known: { email: `a@${ruled}`, name: 'A', company: 'Ruled GmbH' },
				company: 'Ruled GmbH'
			},
			// Most of the domain's people gave it.
			{ email: `new@${ruled}`, known: null, company: 'Ruled GmbH' },
			{ email: `new@${unruled}`, known: null, company: null }
		]);
	});
});
