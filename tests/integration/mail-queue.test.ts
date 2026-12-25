import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpanKind } from '@opentelemetry/api';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/lib/server/db';
import { accessGrant, outboundEmail, subscription } from '../../src/lib/server/db/schema';
import { drainOutbox, enqueueEmail } from '../../src/lib/server/mail/queue';
import { consumeMagicLink } from '../../src/lib/server/identity/magic-link';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';
import type { MailAdapter, OutgoingMail } from '../../src/lib/server/mail';
import type { MailPayload, MailTemplate } from '../../src/lib/server/mail/templates';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { seedGrant, seedRequester } from '../setup/fixtures';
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
 * Mail that earlier files left pending is due now, and a drain here would send it and break the
 * exact counts. Backed off rather than deleted: the rows are not this file's.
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
		expect(row?.lastError).toBe('other');
		expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
	});

	it('does not hand the same row to two concurrent drains', async () => {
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
	 * `send` runs after the claim commits, so while it hangs the row is as a crashed process leaves
	 * it. Released at the end, so no later test claims it.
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

describe('giving up', () => {
	const DAY = 24 * 60 * 60 * 1000;

	async function lasting(seed: { attempts?: number; ageMs?: number } = {}): Promise<string> {
		const to = `lasting-${randomUUID()}@acme.example`;
		await db.insert(outboundEmail).values({
			to,
			template: 'request_denied',
			locale: 'en',
			payload: { reason: '' },
			attempts: seed.attempts ?? 0,
			createdAt: new Date(Date.now() - (seed.ageMs ?? 0))
		});
		return to;
	}

	const smtpError = (fields: object) => Object.assign(new Error('refused'), fields);
	const UNKNOWN_USER = smtpError({
		code: 'EENVELOPE',
		responseCode: 550,
		response: '550 5.1.1 unknown'
	});
	const GREYLISTED = smtpError({
		code: 'EENVELOPE',
		responseCode: 450,
		response: '450 4.1.1 try later'
	});
	const UNREACHABLE = smtpError({ code: 'ECONNREFUSED' });
	const BAD_LOGIN = smtpError({ code: 'EAUTH', responseCode: 535, response: '535 5.7.8 no' });

	const drain = (failure: Error) =>
		drainOutbox(db, {
			limit: 50,
			mailer: {
				send: async () => {
					throw failure;
				}
			},
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});

	it('comes at once when the server knows no such recipient', async () => {
		const to = await lasting();
		await drain(UNKNOWN_USER);
		expect(await rowFor(to)).toMatchObject({
			status: 'failed',
			attempts: 1,
			lastError: 'recipient_rejected (550 5.1.1)'
		});
	});

	it.each([
		['a greylisted recipient', GREYLISTED],
		['a server that is down', UNREACHABLE],
		['a refused login', BAD_LOGIN]
	])('does not come within seven days for %s, and the wait stays under an hour', async (_, why) => {
		const to = await lasting({ attempts: 150, ageMs: 6 * DAY });
		await drain(why);
		const row = await rowFor(to);
		expect(row?.status).toBe('pending');
		expect(row!.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
		expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
	});

	it('comes after seven days', async () => {
		const to = await lasting({ attempts: 150, ageMs: 7 * DAY + 60_000 });
		await drain(UNREACHABLE);
		const row = await rowFor(to);
		expect(row?.status).toBe('failed');
		expect(Math.abs(row!.nextAttemptAt.getTime() - Date.now())).toBeLessThan(60_000);
	});

	it('does not come on the first tries of a mail that waited long for a mail server', async () => {
		const to = await lasting({ ageMs: 30 * DAY });
		await drain(UNREACHABLE);
		expect((await rowFor(to))?.status).toBe('pending');
	});

	it('leaves a mail alone that a purge settled during the send', async () => {
		const to = await lasting();
		const id = (await rowFor(to))!.id;
		await drainOutbox(db, {
			limit: 50,
			mailer: {
				send: async () => {
					await db
						.update(outboundEmail)
						.set({ status: 'failed', to: '', payload: {}, lastError: 'requester purged' })
						.where(eq(outboundEmail.id, id));
					throw UNREACHABLE;
				}
			},
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});
		const [row] = await db.select().from(outboundEmail).where(eq(outboundEmail.id, id));
		expect(row).toMatchObject({ status: 'failed', lastError: 'requester purged' });
	});
});

describe('a mail that is late', () => {
	async function late(
		template: MailTemplate,
		minutes: number,
		payload: MailPayload,
		to = `late-${randomUUID()}@acme.example`
	): Promise<{ to: string; text: string | undefined }> {
		await db.insert(outboundEmail).values({
			to,
			template,
			locale: 'en',
			payload,
			createdAt: new Date(Date.now() - minutes * 60_000)
		});
		let text: string | undefined;
		await drainOutbox(db, {
			limit: 50,
			mailer: {
				async send(mail) {
					if (mail.to === to) text = mail.text;
					return { providerId: undefined };
				}
			},
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});
		return { to, text };
	}
	const url = 'https://trust.example/en/access/verify?token=old';

	it.each(['verify_request', 'sign_in', 'subscription_confirm'] as const)(
		'is not sent once the link that %s is about has expired, and keeps no link',
		async (template) => {
			const { to, text } = await late(template, 31, { url, linkTtlMinutes: 30 });
			expect(text).toBeUndefined();
			expect(await rowFor(to)).toMatchObject({ status: 'failed', payload: {}, lastError: null });
		}
	);

	it('states what is left of the lifetime of its link', async () => {
		const { text } = await late('sign_in', 10, { url, linkTtlMinutes: 30 });
		expect(text).toContain('token=old');
		expect(text).toContain('20 minutes');
	});

	it.each([
		'request_approved',
		'request_acceptance_required',
		'request_approved_unavailable',
		'invite',
		'access_started'
	] as const)('brings a link that works when %s is news', async (template) => {
		const person = await upsertRequester(db, {
			email: `late-${randomUUID()}@acme.example`,
			name: 'A',
			company: 'Acme',
			locale: 'en'
		});
		await seedGrant(db, { requesterId: person.id });
		const { text } = await late(template, 3 * 24 * 60, { url }, person.email);

		expect(text).not.toContain('token=old');
		const token = /token=([^&\s]+)/.exec(text!)![1]!;
		const link = await consumeMagicLink(db, decodeURIComponent(token), 'sign_in');
		expect(link?.requesterId).toBe(person.id);
	});

	it.each([
		['grant_expiring', 'expiresAt'],
		['acceptance_expiring', 'dueAt']
	] as const)('is not sent when the day %s names has passed', async (template, field) => {
		const day = (offset: number) =>
			new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
		const holder = async () => {
			const email = `late-${randomUUID()}@acme.example`;
			await seedGrant(db, { requesterId: await seedRequester(db, { email }) });
			return email;
		};
		expect((await late(template, 60, { [field]: day(-1) }, await holder())).text).toBeUndefined();
		expect((await late(template, 60, { [field]: day(1) }, await holder())).text).toBeDefined();
	});

	it.each(['request_approved', 'access_started', 'grant_expiring'] as const)(
		'is not sent when %s is about access that was revoked since',
		async (template) => {
			const email = `late-${randomUUID()}@acme.example`;
			const grantId = await seedGrant(db, { requesterId: await seedRequester(db, { email }) });
			await db
				.update(accessGrant)
				.set({ revokedAt: new Date() })
				.where(eq(accessGrant.id, grantId));

			expect((await late(template, 60, { url }, email)).text).toBeUndefined();
		}
	);

	it('is not sent to somebody who unsubscribed since, and is no lost mail then', async () => {
		const email = `late-${randomUUID()}@acme.example`;
		await db
			.insert(subscription)
			.values({ email, locale: 'en', confirmedAt: new Date(), lastNotifiedAt: new Date() });
		const notice = { posts: [], manageUrl: url };
		expect((await late('subscription_already', 60, notice, email)).text).toBeDefined();

		await db.delete(subscription).where(eq(subscription.email, email));
		await db.delete(outboundEmail).where(eq(outboundEmail.to, email));
		await db.insert(outboundEmail).values({
			to: email,
			template: 'subscription_already',
			locale: 'en',
			payload: notice,
			attempts: 7,
			lastError: 'timeout',
			createdAt: new Date(Date.now() - 60 * 60_000)
		});
		await drainOutbox(db, {
			limit: 50,
			mailer: { send: () => Promise.reject(new Error('must not be sent')) },
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});
		expect(await rowFor(email)).toMatchObject({ status: 'failed', payload: {}, lastError: null });
	});

	it('keeps the reason when it expired while the server was failing', async () => {
		const to = `late-${randomUUID()}@acme.example`;
		await db.insert(outboundEmail).values({
			to,
			template: 'sign_in',
			locale: 'en',
			payload: { url },
			attempts: 5,
			lastError: 'connection',
			createdAt: new Date(Date.now() - 31 * 60_000)
		});
		await drainOutbox(db, {
			limit: 50,
			mailer: { send: () => Promise.reject(new Error('must not be sent')) },
			from: FROM,
			storage,
			context: MAIL_CONTEXT
		});
		expect(await rowFor(to)).toMatchObject({ status: 'failed', lastError: 'connection' });
	});
});
