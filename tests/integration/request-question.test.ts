import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	decideRequest,
	queueQuestion,
	questionReplyTo,
	submitRequest
} from '../../src/lib/server/access/requests';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { purgeRequester } from '../../src/lib/server/purge';
import { seedStaff } from '../setup/fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, outboundEmail, staffUser } from '../../src/lib/server/db/schema';
import { drainOutbox } from '../../src/lib/server/mail/queue';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import type { MailAdapter, OutgoingMail } from '../../src/lib/server/mail';
import type { StorageAdapter } from '../../src/lib/server/storage';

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

	await queueQuestion(db, { to, locale, question: QUESTION, replyTo });

	const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, to));
	const mailer = capturingMailer();
	await drainOutbox(db, { limit: 10, mailer: mailer.adapter, from: FROM, storage });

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

		expect(mail!.subject).toBe('Eine Frage zu Ihrer Dokumentenanfrage');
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

		// What the route does on "Send a question": the reason field as posted
		// (empty here), and the question to the queue.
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
		await queueQuestion(db, { to: email, locale: 'en', question, replyTo: null });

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
		await db.delete(staffUser).where(eq(staffUser.id, staffId));
	});
});
