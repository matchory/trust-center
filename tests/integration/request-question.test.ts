import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	decideRequest,
	getRequestForAdmin,
	QuestionNotCurrent,
	queueQuestion,
	questionReplyTo,
	submitRequest
} from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { purgeRequester } from '../../src/lib/server/purge';
import { seedStaff } from '../setup/fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, outboundEmail, requester, staffUser } from '../../src/lib/server/db/schema';
import { drainOutbox } from '../../src/lib/server/mail/queue';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import type { MailAdapter, OutgoingMail } from '../../src/lib/server/mail';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { MAIL_CONTEXT } from '../helpers/mail-context';

/**
 * `REQUEST-INFO-BRANCH`: "Send a question" mails the requester the text staff
 * typed, and the answer goes back by email to a person. What is at stake is
 * that the header and the sentence agree — a mail that asks for a reply with no
 * reply address sends the answer to a sending address nobody may read.
 */
const FROM = 'trust-center@test.invalid';
const QUESTION = 'Which legal entity will sign the contract?';

let db: Db;
let close: () => Promise<void>;
let storage: StorageAdapter;
const recipients: string[] = [];

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	storage = createLocalStorage(await mkdtemp(join(tmpdir(), 'question-')));
});

afterAll(async () => {
	if (recipients.length > 0) {
		await db.delete(outboundEmail).where(inArray(outboundEmail.to, recipients));
	}
	await close();
});

// Backs off what other files left pending rather than deleting it, so the
// drain below claims only this file's rows (`mail-queue.test.ts` says why).
beforeEach(async () => {
	await db
		.update(outboundEmail)
		.set({ nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000) })
		.where(eq(outboundEmail.status, 'pending'));
});

function capturingMailer(): { adapter: MailAdapter; sent: OutgoingMail[] } {
	const sent: OutgoingMail[] = [];
	return {
		sent,
		adapter: {
			async send(mail) {
				sent.push(mail);
				return { providerId: 'test-id' };
			}
		}
	};
}

async function askAndDrain(replyTo: string | null, locale = 'en') {
	const to = `requester-${randomUUID()}@acme.example`;
	recipients.push(to);

	await queueQuestion(db, { requestId: randomUUID(), to, locale, question: QUESTION, replyTo });

	const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, to));
	const mailer = capturingMailer();
	await drainOutbox(db, {
		limit: 10,
		mailer: mailer.adapter,
		from: FROM,
		storage,
		context: MAIL_CONTEXT
	});

	return { row: row!, mail: mailer.sent.find((mail) => mail.to === to) };
}

describe('questionReplyTo', () => {
	it('prefers the staff member who asked, then the notification address, then none', () => {
		expect(questionReplyTo('asker@matchory.example', 'team@matchory.example')).toBe(
			'asker@matchory.example'
		);
		expect(questionReplyTo('', 'team@matchory.example')).toBe('team@matchory.example');
		expect(questionReplyTo(null, undefined)).toBeNull();
	});

	// The asker's address is an IdP claim nothing validates before it lands
	// here. Anything but exactly one address falls back as an absent one does.
	it('passes over an asker address that is not exactly one address', async () => {
		const unsafe = 'asker@matchory.example, other@evil.example';

		expect(questionReplyTo(unsafe, 'team@matchory.example')).toBe('team@matchory.example');
		expect(questionReplyTo('Asker <asker@matchory.example>', null)).toBeNull();

		const toTeam = await askAndDrain(questionReplyTo(unsafe, 'team@matchory.example'));
		expect(toTeam.row.payload).toMatchObject({ replyTo: 'team@matchory.example' });
		expect(toTeam.mail!.replyTo).toBe('team@matchory.example');

		const toNobody = await askAndDrain(questionReplyTo(`${unsafe}\r\nBcc: x@evil.example`, null));
		expect(toNobody.row.payload).not.toHaveProperty('replyTo');
		expect(toNobody.mail!.replyTo).toBeUndefined();
		expect(toNobody.mail!.text).not.toMatch(/reply/i);
	});
});

describe('a queued question', () => {
	it('carries the question and sets Reply-To to the asker', async () => {
		const { row, mail } = await askAndDrain('asker@matchory.example');

		expect(row.template).toBe('request_question');
		expect(row.payload).toMatchObject({ question: QUESTION, replyTo: 'asker@matchory.example' });

		expect(mail, 'the question was not sent').toBeDefined();
		expect(mail!.replyTo).toBe('asker@matchory.example');
		expect(mail!.text).toContain(QUESTION);
		expect(mail!.text).toContain('reply to this email');
	});

	it('asks for no reply when there is nowhere for one to go', async () => {
		const { row, mail } = await askAndDrain(null);

		// Omitted rather than empty, so the drain and the template read one
		// condition.
		expect(row.payload).not.toHaveProperty('replyTo');
		expect(mail!.replyTo).toBeUndefined();
		expect(mail!.text).toContain(QUESTION);
		expect(mail!.text).not.toMatch(/reply/i);
	});

	it('renders in the requester’s language', async () => {
		const { mail } = await askAndDrain('asker@matchory.example', 'de');

		expect(mail!.subject).toBe('Acme Test: Eine Frage zu Ihrer Dokumentenanfrage');
		expect(mail!.text).toContain('Bitte antworten Sie auf diese E-Mail.');
	});
});

describe('a requester purge', () => {
	it('leaves no copy of a question asked about their request', async () => {
		// The question is staff-written text about this person's request, so it
		// goes where their address goes. Its only copy is the queued mail's
		// payload — not `access_request.reason`, which a purge leaves in place
		// and egress ships, and not audit meta, which nothing can redact.
		const question = `Which entity will sign? ${randomUUID()}`;
		const email = `asked-${randomUUID()}@asked-${Date.now()}.example`;
		const staffId = await seedStaff(db);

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

		// What the route does on "Send a question": the status, and the question
		// to the queue.
		await decideRequest(db, {
			requestId,
			staffUserId: staffId,
			decision: 'request_info',
			documentIds: [],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: [],
			acceptanceDueDays: 14,
			locales: ['de', 'en'],
			acceptanceScope: 'person'
		});
		await queueQuestion(db, { requestId, to: email, locale: 'en', question, replyTo: null });

		const copies = async () => {
			const pattern = `%${question}%`;
			const [row] = (await db.execute(sql`
				SELECT
					(SELECT count(*) FROM outbound_email WHERE payload::text LIKE ${pattern})::int AS mail,
					(SELECT count(*) FROM access_request
						WHERE reason LIKE ${pattern} OR justification LIKE ${pattern})::int AS request,
					(SELECT count(*) FROM audit_event WHERE meta::text LIKE ${pattern})::int AS audit
			`)) as unknown as { mail: number; request: number; audit: number }[];
			return row!;
		};

		// Precondition: there is a copy to remove, or the assertion below could
		// never fail.
		expect(await copies()).toEqual({ mail: 1, request: 0, audit: 0 });

		const [request] = await db
			.select({ requesterId: accessRequest.requesterId })
			.from(accessRequest)
			.where(eq(accessRequest.id, requestId));
		const queued = await db
			.select({ id: outboundEmail.id })
			.from(outboundEmail)
			.where(eq(outboundEmail.to, email));

		await purgeRequester(db, {
			requesterId: request!.requesterId!,
			staffUserId: staffId,
			ip: null,
			storage
		});

		expect(await copies()).toEqual({ mail: 0, request: 0, audit: 0 });

		// The purge blanks `to`, so this file's address-based cleanup no longer
		// finds these rows; they go by id.
		await db.delete(outboundEmail).where(
			inArray(
				outboundEmail.id,
				queued.map((row) => row.id)
			)
		);
		// The purged requester, by id — its address is blanked too — and the
		// request and its links cascade from it. What it wrote to `audit_event`
		// stays: the log is append-only and refuses the delete.
		await db.delete(requester).where(eq(requester.id, request!.requesterId!));
		await db.delete(staffUser).where(eq(staffUser.id, staffId));
	});
});

describe('asking a question twice', () => {
	// What the route passes for "Send a question", less the scope it ignores.
	const ask = (requestId: string, staffUserId: string, questionAskedAt: Date | null) =>
		decideRequest(db, {
			requestId,
			staffUserId,
			decision: 'request_info',
			documentIds: [],
			tiers: [],
			groupIds: [],
			termDays: 30,
			reason: null,
			requirements: [],
			acceptanceDueDays: 14,
			locales: ['de', 'en'],
			acceptanceScope: 'person',
			questionAskedAt
		});

	it('asks once for two submits of one form, and again from the page as it now stands', async () => {
		const email = `twice-${randomUUID()}@twice-${Date.now()}.example`;
		const staffId = await seedStaff(db);
		const { requestId, magicLinkToken } = await submitRequest(db, {
			email,
			name: 'Twice Asked',
			company: 'Twice GmbH',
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

		try {
			// Concurrent, as a double click on a native POST is: both carry what the
			// page showed, which was no question yet.
			const outcomes = await Promise.allSettled([
				ask(requestId, staffId, null),
				ask(requestId, staffId, null)
			]);
			const asked = outcomes.filter((outcome) => outcome.status === 'fulfilled');
			const refused = outcomes.flatMap((outcome) =>
				outcome.status === 'rejected' ? [outcome.reason] : []
			);
			expect(asked).toHaveLength(1);
			expect(refused).toHaveLength(1);
			expect(refused[0]).toBeInstanceOf(QuestionNotCurrent);

			// The value the page now renders, round-tripped as the form does. A
			// mismatch here — microseconds the form cannot carry — would refuse
			// every follow-up question.
			const shown = (await getRequestForAdmin(db, requestId))!.questionAskedAt;
			expect(shown).toBeInstanceOf(Date);
			const posted = new Date(shown!.toISOString());

			// A colleague's tab from before the question still carries nothing.
			await expect(ask(requestId, staffId, null)).rejects.toBeInstanceOf(QuestionNotCurrent);

			// Two milliseconds of the database's own clock, so the follow-up's
			// `now()` cannot truncate to the millisecond the first question holds.
			// In that one case the comparison below fails, and so does the last
			// refusal: a form carrying the old value would still match.
			await db.execute(sql`SELECT pg_sleep(0.002)`);

			// A follow-up from the page as it stands is a deliberate second question.
			await expect(ask(requestId, staffId, posted)).resolves.toMatchObject({
				status: 'info_requested'
			});
			const after = (await getRequestForAdmin(db, requestId))!.questionAskedAt;
			expect(after!.getTime()).toBeGreaterThan(posted.getTime());
			await expect(ask(requestId, staffId, posted)).rejects.toBeInstanceOf(QuestionNotCurrent);
		} finally {
			// The requester cascades to the request.
			await db.delete(requester).where(eq(requester.email, email));
			await db.delete(staffUser).where(eq(staffUser.id, staffId));
		}
	});
});
