import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpanKind } from '@opentelemetry/api';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import { outboundEmail } from '../../src/lib/server/db/schema';
import { drainOutbox, enqueueEmail } from '../../src/lib/server/mail/queue';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';
import type { MailAdapter, OutgoingMail } from '../../src/lib/server/mail';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { MAIL_CONTEXT } from '../helpers/mail-context';

const FROM = 'trust-center@test.invalid';

let db: Db;
let close: () => Promise<void>;
let storage: StorageAdapter;

const spans = recordingSpans();

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	storage = createLocalStorage(await mkdtemp(join(tmpdir(), 'mail-attachment-')));
});

afterAll(async () => {
	await close();
});

/**
 * Every mail an earlier file left pending is due *now*, and a drain in this
 * file claims it: one extra `mail send` span, one extra `sent`. That is the
 * whole of MAIL-SPAN-FLAKE — `recordingSpans()` already resets the exporter per
 * test, so the surplus span is a surplus *send*, not a stale recording. It
 * needed a file shuffle to put such a file first and a test shuffle to put the
 * telemetry case ahead of the `attachments` block whose sweep used to hide it:
 * seed 3 over the whole suite drained `expiry.test.ts`'s leftover
 * `grant_expiring` row and read two spans where the case asserts one.
 *
 * Backing those rows off rather than deleting rows this file did not create,
 * because a table-wide sweep here is what turned one file's leftovers into
 * another file's failure elsewhere in this suite. It is also the queue's own
 * idiom: `drainOutbox` moves `next_attempt_at` by five minutes to claim a row.
 * An hour, so a slow run cannot walk back into the window.
 */
beforeEach(async () => {
	await db
		.update(outboundEmail)
		.set({ nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000) })
		.where(eq(outboundEmail.status, 'pending'));
});

function mailerThat(behaviour: 'succeed' | 'fail'): { adapter: MailAdapter; sent: string[] } {
	const sent: string[] = [];

	return {
		sent,
		adapter: {
			async send(mail) {
				if (behaviour === 'fail') throw new Error('smtp is down');
				sent.push(mail.to);
				return { providerId: 'test-id' };
			}
		}
	};
}

async function enqueueOne(): Promise<string> {
	const to = `person-${randomUUID()}@acme.example`;

	await enqueueEmail(db, {
		to,
		template: 'verify_request',
		locale: 'en',
		payload: { url: 'https://t.example/a' }
	});

	return to;
}

async function rowFor(to: string) {
	const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, to));
	return row;
}

describe('drainOutbox', () => {
	it('sends a pending mail and marks it sent', async () => {
		const to = await enqueueOne();
		const mailer = mailerThat('succeed');

		const result = await drainOutbox(db, {
			limit: 50,
			mailer: mailer.adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		expect(result.sent).toBeGreaterThanOrEqual(1);
		expect(mailer.sent).toContain(to);

		const row = await rowFor(to);
		expect(row?.status).toBe('sent');
		expect(row?.sentAt).not.toBeNull();
		expect(row?.providerId).toBe('test-id');
	});

	it('renders the mail at send time, in the row locale', async () => {
		const to = `person-${randomUUID()}@acme.example`;
		await enqueueEmail(db, {
			to,
			template: 'verify_request',
			locale: 'de',
			payload: { url: 'https://t.example/xyz' }
		});

		let body = '';
		await drainOutbox(db, {
			limit: 50,
			from: FROM,
			storage,
			context: MAIL_CONTEXT,
			mailer: {
				async send(mail) {
					if (mail.to === to) body = mail.text;
					return { providerId: undefined };
				}
			}
		});

		expect(body).toContain('https://t.example/xyz');
		// German, because that is what the row says — not the ambient locale of
		// whatever request happened to run last.
		expect(body).toContain('Trust Center');
		expect(body).toMatch(/Bestätigen|einmalig/);
	});

	it('leaves a failed mail pending, with a backed-off next attempt', async () => {
		const to = await enqueueOne();

		await drainOutbox(db, {
			limit: 50,
			mailer: mailerThat('fail').adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		const row = await rowFor(to);
		expect(row?.status).toBe('pending');
		expect(row?.attempts).toBe(1);
		// The reason, never the thrown message: that is the server's sentence,
		// and a bounce's names its recipient (issue #11).
		expect(row?.lastError).toBe('other');
		// Backed off, so the next tick does not immediately retry it.
		expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
	});

	it('gives up after the attempt ceiling and marks the mail failed', async () => {
		const to = await enqueueOne();

		// Drive it to the ceiling rather than waiting out five backoffs.
		await db.update(outboundEmail).set({ attempts: 4 }).where(eq(outboundEmail.to, to));

		await drainOutbox(db, {
			limit: 50,
			mailer: mailerThat('fail').adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		expect((await rowFor(to))?.status).toBe('failed');
	});

	it('does not hand the same row to two concurrent drains', async () => {
		// The whole point of FOR UPDATE SKIP LOCKED. Without it two replicas both
		// send, and the recipient gets the same magic link twice.
		const to = await enqueueOne();
		const first = mailerThat('succeed');
		const second = mailerThat('succeed');

		await Promise.all([
			drainOutbox(db, {
				limit: 50,
				mailer: first.adapter,
				from: FROM,
				storage,
				context: MAIL_CONTEXT
			}),
			drainOutbox(db, {
				limit: 50,
				mailer: second.adapter,
				from: FROM,
				storage,
				context: MAIL_CONTEXT
			})
		]);

		const delivered = [...first.sent, ...second.sent].filter((address) => address === to);
		expect(delivered).toHaveLength(1);
	});

	/**
	 * The claim stamp is what stops a drain that dies mid-send from having its
	 * mail sent again by the very next tick. The seam is a mailer whose `send`
	 * stays unsettled until the test lets it go: `drainOutbox` calls `send` only
	 * after the claim transaction has committed, so while it hangs the row is in
	 * exactly the state a crashed process leaves behind — claimed, committed,
	 * unlocked, not yet marked sent. A second drain then runs against that state.
	 * The first drain is released afterwards, so its row ends `sent` and nothing
	 * is left in flight for a later test to claim.
	 */
	it('does not hand a claimed row to the next drain while its send is in flight', async () => {
		const to = await enqueueOne();

		let release!: () => void;
		let sending!: () => void;
		const inFlight = new Promise<void>((resolve) => (sending = resolve));
		const hung: MailAdapter = {
			async send(mail) {
				if (mail.to !== to) return { providerId: 'other' };
				sending();
				await new Promise<void>((resolve) => (release = resolve));
				return { providerId: 'hung' };
			}
		};

		const first = drainOutbox(db, {
			limit: 50,
			mailer: hung,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});
		await inFlight;

		const next = mailerThat('succeed');
		await drainOutbox(db, {
			limit: 50,
			mailer: next.adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		release();
		await first;

		expect(next.sent).not.toContain(to);
		expect((await rowFor(to))?.providerId).toBe('hung');
	});

	it('does not claim a mail whose next attempt is in the future', async () => {
		const to = await enqueueOne();
		await db
			.update(outboundEmail)
			.set({ nextAttemptAt: new Date(Date.now() + 60_000) })
			.where(eq(outboundEmail.to, to));

		const mailer = mailerThat('succeed');
		await drainOutbox(db, {
			limit: 50,
			mailer: mailer.adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		expect(mailer.sent).not.toContain(to);
	});
});

describe('attachments', () => {
	// These two assert on exact sent/failed counts. What makes that safe is the
	// file-level `beforeEach` above, not a sweep here: it used to delete the
	// whole table, which both reached rows this file never created and only
	// worked while this block happened to run before the telemetry one.
	it('sends a queued attachment by resolving its storage key at send time', async () => {
		const key = newStorageKey();
		await storage.put(key, new TextEncoder().encode('%PDF-1.7 fixture'));

		await enqueueEmail(db, {
			to: `signer-${randomUUID()}@acme.example`,
			template: 'nda_record',
			locale: 'en',
			payload: {
				agreement: 'Mutual NDA',
				attachments: [
					{ filename: 'acceptance.pdf', contentType: 'application/pdf', storageKey: key }
				]
			}
		});

		const sent: OutgoingMail[] = [];
		await drainOutbox(db, {
			limit: 5,
			from: FROM,
			context: MAIL_CONTEXT,
			mailer: {
				send: async (mail) => {
					sent.push(mail);
					return { providerId: 'x' };
				}
			},
			storage
		});

		expect(sent).toHaveLength(1);
		expect(sent[0]?.attachments?.[0]?.filename).toBe('acceptance.pdf');
		expect(new TextDecoder().decode(sent[0]!.attachments![0]!.content)).toContain('%PDF');
	});

	it('fails the row rather than the send when the object is gone', async () => {
		// A record deleted by a purge between queueing and draining. The mail must
		// not go out with a missing attachment and must not retry forever.
		await enqueueEmail(db, {
			to: `signer-${randomUUID()}@acme.example`,
			template: 'nda_record',
			locale: 'en',
			payload: {
				agreement: 'Mutual NDA',
				attachments: [
					{ filename: 'a.pdf', contentType: 'application/pdf', storageKey: newStorageKey() }
				]
			}
		});

		const { sent, failed } = await drainOutbox(db, {
			limit: 5,
			from: FROM,
			context: MAIL_CONTEXT,
			mailer: {
				send: async () => {
					throw new Error('the mailer must not be reached');
				}
			},
			storage
		});

		expect(sent).toBe(0);
		expect(failed).toBe(1);
	});
});

describe('outbound_email.last_error', () => {
	/** Drizzle wraps the driver error; the constraint's name is on the cause. */
	const violates = (error: unknown) =>
		(error as { cause?: { code?: string; constraint_name?: string } }).cause?.code === '23514' &&
		(error as { cause?: { constraint_name?: string } }).cause?.constraint_name ===
			'outbound_email_last_error_check';

	// The drain is one writer; the constraint is what holds for any other, a
	// raw UPDATE included.
	it('refuses a server sentence from any writer', async () => {
		const to = await enqueueOne();

		const write = db
			.update(outboundEmail)
			.set({ lastError: `550 5.1.1 <${to}>: Recipient address rejected` })
			.where(eq(outboundEmail.to, to));

		await expect(write).rejects.toSatisfy(violates);
	});

	it('accepts a reason, with and without the reply codes', async () => {
		const to = await enqueueOne();

		for (const value of ['recipient_rejected (550 5.1.1)', 'rejected (554)', 'timeout', null]) {
			await db.update(outboundEmail).set({ lastError: value }).where(eq(outboundEmail.to, to));
			expect((await rowFor(to))?.lastError).toBe(value);
		}
	});
});

describe('mail drain telemetry', () => {
	it('emits one span per send, naming the template and never the address', async () => {
		// `access_link` is not a real MailTemplate (the file has no such id, and
		// `renderTemplate`'s exhaustive switch would return undefined for it,
		// failing the row before the mailer is ever called) — `sign_in` is the
		// closest existing template with a matching `{ url }` payload shape.
		await db.insert(outboundEmail).values({
			to: 'telemetry-probe@example.test',
			template: 'sign_in',
			locale: 'de',
			payload: { url: 'https://trust.example/de/access' }
		});

		await drainOutbox(db, {
			limit: 10,
			mailer: mailerThat('succeed').adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		const sendSpans = spans().filter((span) => span.name === 'mail send');
		expect(sendSpans).toHaveLength(1);
		expect(sendSpans[0]?.attributes['mail.template']).toBe('sign_in');
		// CLIENT rather than the SDK's default INTERNAL: SMTP is the application's
		// only outbound egress, and a service map keys on the span kind.
		expect(sendSpans[0]?.kind).toBe(SpanKind.CLIENT);
		expectNoSensitiveAttributes(sendSpans[0]);
	});
});

describe('a question past its seven days', () => {
	async function question(ageDays: number): Promise<string> {
		const to = `question-${randomUUID()}@acme.example`;
		await db.insert(outboundEmail).values({
			to,
			template: 'request_question',
			locale: 'en',
			payload: { requestId: randomUUID(), question: 'Which entity signs?' },
			createdAt: new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
		});
		return to;
	}

	it('is not sent, though the sweep that withdraws it has not run yet', async () => {
		// The console says a question waits seven days and is then withdrawn;
		// the sweep runs every six hours, so the drain is what keeps that exact.
		const fresh = await question(6);
		const stale = await question(8);
		const { adapter, sent } = mailerThat('succeed');

		await drainOutbox(db, {
			limit: 10,
			mailer: adapter,
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

		expect(sent).toContain(fresh);
		expect(sent).not.toContain(stale);
		const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, stale));
		expect(row!.status).toBe('pending');
	});
});
