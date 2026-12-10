import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queueQuestion, questionReplyTo } from '../../src/lib/server/access/requests';
import { createDb, type Db } from '../../src/lib/server/db';
import { outboundEmail } from '../../src/lib/server/db/schema';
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
