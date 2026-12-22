import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedAgreement, seedDocument, seedStaff, SeededRows } from '../setup/fixtures';

/**
 * The request detail page's decision actions, called as the route calls them.
 * What is at stake is that the request, the audit log and the mail queue agree
 * about a question: asked, recorded and queued, or none of the three.
 */
beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'request-decision-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

const STAFF_EMAIL = 'asker@matchory.example';
let staffId: string;
/** Every requester this file created; the request cascades from it. */
const emails: string[] = [];
const seeded = new SeededRows();

beforeAll(async () => {
	const { db } = await modules();
	staffId = await seedStaff(db);
});

afterAll(async () => {
	// `audit_event` is append-only and is deliberately not swept.
	const { db, schema } = await modules();
	if (emails.length > 0) {
		await db.delete(schema.outboundEmail).where(inArray(schema.outboundEmail.to, emails));
		await db.delete(schema.requester).where(inArray(schema.requester.email, emails));
	}
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

/** A verified request no rule decided, waiting on staff. */
async function pendingRequest(): Promise<{ requestId: string; email: string }> {
	const { db } = await modules();
	const { submitRequest } = await import('../../src/lib/server/access/requests');
	const { verifyRequest } = await import('../../src/lib/server/access/verify');

	const email = `decided-${randomUUID()}@decided-${randomUUID().slice(0, 8)}.example`;
	emails.push(email);

	const { requestId, magicLinkToken } = await submitRequest(db, {
		email,
		name: 'Asked Person',
		company: 'Asked GmbH',
		justification: null,
		documentIds: [],
		tiers: ['request'],
		locale: 'en',
		linkTtlMinutes: 60
	});
	const verified = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'en',
		grantTtlDays: 30
	});
	if (!verified.ok || verified.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${JSON.stringify(verified)}`);
	}

	return { requestId, email };
}

type Outcome =
	| { kind: 'redirect'; status: number; location: string }
	| { kind: 'failure'; status: number; data: Record<string, unknown> }
	| { kind: 'done' };

/** Posts the decision form to one of its three actions. */
async function submit(
	action: 'approve' | 'deny' | 'requestInfo',
	requestId: string,
	fields: Record<string, string>
): Promise<Outcome> {
	const { actions } =
		await import('../../src/routes/(admin)/admin/requests/[id=uuid]/+page.server');
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) form.set(name, value);

	const event = fakeRequestEvent({
		params: { id: requestId },
		locals: { locale: 'en', staff: { id: staffId, email: STAFF_EMAIL } } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });

	try {
		const result = (await (actions[action] as (event: unknown) => Promise<unknown>)({
			...event,
			request
		})) as { status: number; data: Record<string, unknown> } | undefined;
		return result
			? { kind: 'failure', status: result.status, data: result.data }
			: { kind: 'done' };
	} catch (thrown) {
		// SvelteKit's `redirect` throws; anything else is the action failing.
		const redirect = thrown as { status?: number; location?: string };
		if (typeof redirect.location !== 'string') throw thrown;
		return { kind: 'redirect', status: redirect.status!, location: redirect.location };
	}
}

async function requestRow(requestId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select()
		.from(schema.accessRequest)
		.where(eq(schema.accessRequest.id, requestId));
	return row!;
}

async function questionEvents(requestId: string) {
	const { db, schema } = await modules();
	return db
		.select({ id: schema.auditEvent.id })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.subjectId, requestId),
				eq(schema.auditEvent.action, 'access_request.info_requested')
			)
		);
}

async function questionMails(email: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.outboundEmail)
		.where(
			and(eq(schema.outboundEmail.to, email), eq(schema.outboundEmail.template, 'request_question'))
		);
}

describe('send a question', () => {
	it('asks, records and queues together, or does none of the three', async () => {
		const { db } = await modules();
		const { requestId, email } = await pendingRequest();

		// The queue refuses this one address, in the database, so the failure is
		// the real statement's and reaches the action however it holds its handle.
		const name = `refuse_question_${randomUUID().replaceAll('-', '')}`;
		await db.execute(
			sql.raw(`
				CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS
				$$ BEGIN RAISE EXCEPTION 'queue unavailable'; END $$;
				CREATE TRIGGER ${name} BEFORE INSERT ON outbound_email
				FOR EACH ROW WHEN (NEW."to" = '${email}') EXECUTE FUNCTION ${name}()
			`)
		);

		try {
			await expect(
				submit('requestInfo', requestId, { question: 'Which entity signs?', questionAskedAt: '' })
			).rejects.toThrow(/queue unavailable|Failed query/);
		} finally {
			await db.execute(sql.raw(`DROP TRIGGER ${name} ON outbound_email; DROP FUNCTION ${name}()`));
		}

		// Nothing went out, so nothing may say a question was asked: a marked
		// request would refuse the operator's retry as "already asked".
		const untouched = await requestRow(requestId);
		expect(untouched.status).toBe('pending');
		expect(untouched.questionAskedAt).toBeNull();
		expect(await questionEvents(requestId)).toHaveLength(0);

		// The retry of the same form, as a reload re-sends it.
		const retried = await submit('requestInfo', requestId, {
			question: 'Which entity signs?',
			questionAskedAt: ''
		});
		expect(retried).toMatchObject({ kind: 'redirect', status: 303 });

		const asked = await requestRow(requestId);
		expect(asked.status).toBe('info_requested');
		expect(asked.questionAskedAt).toBeInstanceOf(Date);
		expect(await questionEvents(requestId)).toHaveLength(1);
		expect(await questionMails(email)).toHaveLength(1);
	});

	it('leaves the reason for the requester alone', async () => {
		const { db, schema } = await modules();
		const { requestId } = await pendingRequest();
		await db
			.update(schema.accessRequest)
			.set({ reason: 'stored before' })
			.where(eq(schema.accessRequest.id, requestId));

		// One form posts every field, so a denial reason drafted beside the scope
		// arrives with the question. Nothing sent it to anybody.
		const asked = await submit('requestInfo', requestId, {
			question: 'Which entity signs?',
			questionAskedAt: '',
			reason: 'a denial somebody was drafting'
		});
		expect(asked).toMatchObject({ kind: 'redirect', status: 303 });

		const row = await requestRow(requestId);
		expect(row.status).toBe('info_requested');
		expect(row.reason).toBe('stored before');
	});

	it('refuses a question longer than a mail body should carry', async () => {
		const { requestId, email } = await pendingRequest();

		const refused = await submit('requestInfo', requestId, {
			question: 'x'.repeat(2001),
			questionAskedAt: ''
		});
		expect(refused).toMatchObject({
			kind: 'failure',
			status: 400,
			data: { field: 'question', message: 'too-long' }
		});
		expect((await requestRow(requestId)).status).toBe('pending');

		// A browser counts a line break as one character against `maxlength` and
		// submits it as two, so a box the browser let somebody fill must pass.
		const full = await submit('requestInfo', requestId, {
			question: `${'x'.repeat(1990)}${'\r\n'.repeat(9)}x`,
			questionAskedAt: ''
		});
		expect(full).toMatchObject({ kind: 'redirect', status: 303 });
		expect(await questionMails(email)).toHaveLength(1);
	});

	it('hands a refused question back, so the page can show what was typed', async () => {
		const { requestId, email } = await pendingRequest();
		const typed = 'Which entity signs,\nand who countersigns?';

		expect(
			await submit('requestInfo', requestId, { question: 'First.', questionAskedAt: '' })
		).toMatchObject({ kind: 'redirect' });

		// A colleague's tab from before that question: refused, and the text
		// somebody wrote in it is not thrown away with the refusal.
		const stale = await submit('requestInfo', requestId, { question: typed, questionAskedAt: '' });
		expect(stale).toEqual({
			kind: 'failure',
			status: 409,
			data: { field: 'decision', message: 'question-not-current', question: typed }
		});
		expect(await questionMails(email)).toHaveLength(1);

		const tooLong = await submit('requestInfo', requestId, {
			question: 'x'.repeat(2001),
			questionAskedAt: ''
		});
		expect(tooLong).toMatchObject({
			kind: 'failure',
			status: 400,
			data: { question: 'x'.repeat(2001) }
		});
	});
});

describe('deciding a request', () => {
	// With no `SMTP_URL` a queued question waits for a mail server that may be
	// configured months later; it must not then ask about a request long decided.
	it.each([
		['deny', 'denied'],
		['approve', 'approved']
	] as const)('%s withdraws a question still waiting to be sent', async (action, status) => {
		const decided = await pendingRequest();
		const other = await pendingRequest();
		for (const { requestId } of [decided, other]) {
			expect(
				await submit('requestInfo', requestId, { question: 'Which entity?', questionAskedAt: '' })
			).toMatchObject({ kind: 'redirect' });
		}
		expect((await questionMails(decided.email)).map((row) => row.status)).toEqual(['pending']);

		expect(await submit(action, decided.requestId, { tiers: 'request', termDays: '30' })).toEqual({
			kind: 'done'
		});
		expect((await requestRow(decided.requestId)).status).toBe(status);

		// Settled as a purge settles one: out of the drain's reach, and the
		// question's only copy gone with it.
		const [withdrawn] = await questionMails(decided.email);
		expect(withdrawn).toMatchObject({ status: 'failed', lastError: null, attempts: 0 });
		expect(withdrawn!.payload).toEqual({});

		// Somebody else's open request keeps its question.
		const [kept] = await questionMails(other.email);
		expect(kept).toMatchObject({ status: 'pending', payload: { question: 'Which entity?' } });
	});
});

describe('approving somebody who already accepted the agreement', () => {
	it('records the approval before the term it starts', async () => {
		const { db, schema } = await modules();
		const { recordAcceptance } = await import('../../src/lib/server/nda/acceptance');
		const suffix = randomUUID().slice(0, 8);
		const agreement = await seedAgreement(db, {
			slug: `decided-${suffix}`,
			locales: ['de', 'en']
		});
		seeded.templates.push(agreement.templateId);
		const documentId = await seedDocument(db, { slug: `decided-${suffix}`, tier: 'request' });
		seeded.documents.push(documentId);
		const [group] = await db
			.insert(schema.accessGroup)
			.values({ slug: `decided-${suffix}`, ndaTemplateId: agreement.templateId })
			.returning({ id: schema.accessGroup.id });
		seeded.groups.push(group!.id);
		await db.insert(schema.documentGroup).values({ documentId, groupId: group!.id });

		const { requestId } = await pendingRequest();
		const { requesterId } = (await requestRow(requestId))!;
		await recordAcceptance(db, {
			requesterId: requesterId!,
			versionId: agreement.versionId,
			typedName: 'Asked Person',
			sha256: agreement.sha256,
			ip: null,
			ua: null,
			locales: ['de', 'en']
		});

		await submit('approve', requestId, { documentIds: documentId, termDays: '30' });
		const [grant] = await db
			.select()
			.from(schema.accessGrant)
			.where(eq(schema.accessGrant.requestId, requestId));
		expect(grant!.expiresAt).not.toBeNull();

		const log = await db
			.select({ action: schema.auditEvent.action })
			.from(schema.auditEvent)
			.where(inArray(schema.auditEvent.subjectId, [requestId, grant!.id]))
			.orderBy(schema.auditEvent.seq);
		expect(log.map((event) => event.action).slice(-2)).toEqual([
			'access_request.approved',
			'access_grant.activated'
		]);

		await db
			.delete(schema.accessGrantAcceptance)
			.where(eq(schema.accessGrantAcceptance.grantId, grant!.id));
		await db.delete(schema.ndaAcceptance).where(eq(schema.ndaAcceptance.requesterId, requesterId!));
	});
});

describe('what the approval mail tells the requester to do', () => {
	/** A document in a group of its own carrying a new agreement. */
	async function gated(published: boolean) {
		const { db, schema } = await modules();
		const suffix = randomUUID().slice(0, 8);
		const { templateId } = await seedAgreement(db, {
			slug: `mail-${suffix}`,
			locales: ['de', 'en']
		});
		seeded.templates.push(templateId);
		const documentId = await seedDocument(db, { slug: `mail-${suffix}`, tier: 'request' });
		seeded.documents.push(documentId);
		if (!published) {
			await db
				.update(schema.document)
				.set({ status: 'draft' })
				.where(eq(schema.document.id, documentId));
		}
		const [group] = await db
			.insert(schema.accessGroup)
			.values({ slug: `mail-${suffix}`, ndaTemplateId: templateId })
			.returning({ id: schema.accessGroup.id });
		seeded.groups.push(group!.id);
		await db.insert(schema.documentGroup).values({ documentId, groupId: group!.id });
		return { templateId, groupId: group!.id };
	}

	/** Approves the groups and answers the one mail that went out for it. */
	async function approvalMail(groupIds: string[], fields: Record<string, string> = {}) {
		const { db, schema } = await modules();
		const { actions } =
			await import('../../src/routes/(admin)/admin/requests/[id=uuid]/+page.server');
		const { requestId, email } = await pendingRequest();
		const form = new FormData();
		form.set('termDays', '30');
		for (const id of groupIds) form.append('groupIds', id);
		for (const [name, value] of Object.entries(fields)) form.append(name, value);
		const event = fakeRequestEvent({
			params: { id: requestId },
			locals: { locale: 'en', staff: { id: staffId, email: STAFF_EMAIL } } as never
		});
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		await (actions.approve as (event: unknown) => Promise<unknown>)({ ...event, request });

		const [grant] = await db
			.select()
			.from(schema.accessGrant)
			.where(eq(schema.accessGrant.requestId, requestId));
		const mails = await db
			.select()
			.from(schema.outboundEmail)
			.where(
				and(
					eq(schema.outboundEmail.to, email),
					sql`${schema.outboundEmail.template} LIKE 'request_a%'`
				)
			);
		expect(mails).toHaveLength(1);
		// Requirements refer to the template, which the clean-up removes.
		await db.delete(schema.accessGrantNda).where(eq(schema.accessGrantNda.grantId, grant!.id));
		return { grant: grant!, template: mails[0]!.template, payload: mails[0]!.payload };
	}

	it('counts the agreements they can accept now, not those of drafts', async () => {
		const shown = await gated(true);
		const draft = await gated(false);
		expect(await approvalMail([shown.groupId, draft.groupId])).toMatchObject({
			template: 'request_acceptance_required',
			payload: { agreementCount: 1 }
		});
	});

	it('asks for no agreement when only drafts carry one', async () => {
		const draft = await gated(false);
		const mail = await approvalMail([draft.groupId]);
		expect(mail.grant.expiresAt).toBeNull();
		expect(mail).toMatchObject({
			template: 'request_approved_unavailable',
			payload: { expiresAt: '' }
		});
	});

	it('does not call no documents ready when the term has begun', async () => {
		const draft = await gated(false);
		const mail = await approvalMail([draft.groupId], {
			requirements: draft.templateId,
			waived: draft.templateId
		});
		expect(mail.grant.expiresAt).not.toBeNull();
		expect(mail).toMatchObject({
			template: 'request_approved_unavailable',
			payload: { expiresAt: mail.grant.expiresAt!.toISOString().slice(0, 10) }
		});
	});
});
