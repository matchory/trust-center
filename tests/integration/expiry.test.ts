import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGrant, grantState } from '../../src/lib/server/access/grants';
import {
	closeUnacceptedGrants,
	expiringSoon,
	sendAcceptanceReminders,
	sendExpiryReminders
} from '../../src/lib/server/access/expiry';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	documentCategory,
	document as documentTable,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { drainOutbox } from '../../src/lib/server/mail/queue';
import type { OutgoingMail } from '../../src/lib/server/mail';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { MAIL_CONTEXT } from '../helpers/mail-context';
import { seedAgreement, seedDocument, SeededRows } from '../setup/fixtures';

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let docId: string;
/** Asks for an agreement anybody can accept, which is what the nudge and the sweep act on. */
let gatedDocId: string;
const seeded = new SeededRows();

const REMINDER_DAYS = 7;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `cat-${randomUUID()}` })
		.returning();
	const [doc] = await db
		.insert(documentTable)
		.values({
			slug: `expiry-${randomUUID()}`,
			categoryId: category!.id,
			tier: 'request',
			status: 'published'
		})
		.returning();
	docId = doc!.id;

	gatedDocId = await seedDocument(db, { slug: `expiry-gated-${randomUUID()}`, tier: 'request' });
	const { templateId } = await seedAgreement(db, {
		slug: `expiry-${randomUUID()}`,
		locales: LOCALES
	});
	const groupId = await createGroup(db, {
		slug: `expiry-${randomUUID()}`,
		position: 0,
		ndaTemplateId: templateId
	});
	await setDocumentGroups(db, gatedDocId, [groupId]);
	const [gated] = await db
		.select({ categoryId: documentTable.categoryId })
		.from(documentTable)
		.where(eq(documentTable.id, gatedDocId));
	seeded.templates.push(templateId);
	seeded.groups.push(groupId);
	seeded.documents.push(gatedDocId, docId);
	seeded.categories.push(category!.id, gated!.categoryId);
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await close();
});

beforeEach(async () => {
	// Every case counts the queue for its own requester, but a stray row from a
	// prior case would still be picked up by the job's own query.
	await db.delete(outboundEmail);
});

const days = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

async function seed(options: {
	expiresAt: Date | null;
	acceptanceDueAt?: Date | null;
	locale?: string;
	revoked?: boolean;
}): Promise<{ requesterId: string; email: string; grantId: string }> {
	const email = `expiry-${randomUUID()}@expiry.example`;
	const [person] = await db
		.insert(requester)
		.values({
			email,
			name: 'Expiry Fixture',
			company: 'Acme',
			companyDomain: 'expiry.example',
			locale: options.locale ?? 'de'
		})
		.returning({ id: requester.id });

	const { grantId } = await createGrant(db, {
		requesterId: person!.id,
		requestId: null,
		// A waiting grant waits on something: its document asks for an agreement.
		documentIds: [options.expiresAt === null ? gatedDocId : docId],
		tiers: [],
		groupIds: [],
		termDays: 30,
		expiresAt: options.expiresAt,
		acceptanceDueAt: options.acceptanceDueAt ?? null
	});

	seeded.requesters.push(person!.id);
	seeded.grants.push(grantId);

	if (options.revoked) {
		await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));
	}

	return { requesterId: person!.id, email, grantId };
}

async function reminders(email: string) {
	return db
		.select()
		.from(outboundEmail)
		.where(and(eq(outboundEmail.to, email), eq(outboundEmail.template, 'grant_expiring')));
}

describe('sendExpiryReminders', () => {
	it('queues one reminder for a grant inside the reminder window', async () => {
		const { email, grantId } = await seed({ expiresAt: days(3) });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		const queued = await reminders(email);
		expect(queued).toHaveLength(1);
		// Never "0 documents": the count is the grant's own scope.
		expect(queued[0]?.payload).toMatchObject({ documentCount: 1 });

		const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(grant?.expiryReminderSentAt).not.toBeNull();
	});

	it('does not queue a second reminder on the next run', async () => {
		// expiry_reminder_sent_at is what makes this true. Without it the job
		// mails the same person every tick until the grant lapses.
		const { email } = await seed({ expiresAt: days(3) });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });
		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		expect(await reminders(email)).toHaveLength(1);
	});

	it('ignores a grant that expires beyond the window', async () => {
		const { email } = await seed({ expiresAt: days(REMINDER_DAYS + 5) });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		expect(await reminders(email)).toHaveLength(0);
	});

	it('ignores a revoked grant', async () => {
		const { email } = await seed({ expiresAt: days(3), revoked: true });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		expect(await reminders(email)).toHaveLength(0);
	});

	it('ignores an already-expired grant', async () => {
		// A reminder after the fact is noise, and the lapse itself needs no job:
		// grantedDocuments filters on expiresAt, so access ends on its own.
		const { email } = await seed({ expiresAt: days(-1) });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		expect(await reminders(email)).toHaveLength(0);
	});

	it('ignores a purged requester', async () => {
		const { email, requesterId } = await seed({ expiresAt: days(3) });
		await db
			.update(requester)
			.set({ purgedAt: new Date(), email: `purged-${randomUUID()}@invalid` })
			.where(eq(requester.id, requesterId));

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		expect(await reminders(email)).toHaveLength(0);
	});

	it('sends the reminder in the requester locale', async () => {
		const { email } = await seed({ expiresAt: days(3), locale: 'en' });

		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });

		const [queued] = await reminders(email);
		expect(queued?.locale).toBe('en');
	});
});

describe('the acceptance nudge and the closing sweep', () => {
	const soon = () => days(2);
	const past = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

	it('nudges an inert grant before its acceptance deadline, once', async () => {
		await seed({ expiresAt: null, acceptanceDueAt: soon() });

		expect((await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES })).queued).toBe(
			1
		);
		expect((await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES })).queued).toBe(
			0
		);
	});

	it('does not spend the expiry reminder on an inert grant', async () => {
		// Reusing expiry_reminder_sent_at would stamp it while the grant is inert,
		// and sendExpiryReminders filters isNull(expiryReminderSentAt) — so access
		// would later end with no warning, for every grant that went through an NDA,
		// with nothing failing and nothing logged.
		const { grantId } = await seed({ expiresAt: null, acceptanceDueAt: soon() });
		await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES });

		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(row?.acceptanceReminderSentAt).not.toBeNull();
		expect(row?.expiryReminderSentAt).toBeNull();
	});

	it('leaves live grants to the expiry reminder', async () => {
		await seed({ expiresAt: soon() });
		expect((await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES })).queued).toBe(
			0
		);
	});

	it('closes a grant past its acceptance deadline', async () => {
		const { grantId } = await seed({ expiresAt: null, acceptanceDueAt: past() });
		await closeUnacceptedGrants(db, { locales: LOCALES });

		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(row?.closedAt).not.toBeNull();
		// Correctness never depended on the sweep — the activation predicate already
		// excluded this grant. The row is what Phase 5 will count.
		expect(grantState(row!, new Date())).toBe('unaccepted');
	});
});

describe('the reminders as sent', () => {
	// Both used to send the reader to "our Trust Center" with no link, and the
	// acceptance nudge is the one mail that rescues a grant before it lapses.
	it('carry a link to where the reader acts, and name who sent them', async () => {
		const expiring = await seed({ expiresAt: days(3), locale: 'en' });
		const unsigned = await seed({ expiresAt: null, acceptanceDueAt: days(2), locale: 'de' });
		await sendExpiryReminders(db, { reminderDays: REMINDER_DAYS, locales: LOCALES });
		await sendAcceptanceReminders(db, { reminderDays: 3, locales: LOCALES });

		const sent: OutgoingMail[] = [];
		await drainOutbox(db, {
			limit: 50,
			from: 'trust-center@test.invalid',
			storage: {} as StorageAdapter,
			context: MAIL_CONTEXT,
			mailer: {
				async send(mail) {
					sent.push(mail);
					return { providerId: 'x' };
				}
			}
		});

		const grantMail = sent.find((mail) => mail.to === expiring.email);
		const acceptanceMail = sent.find((mail) => mail.to === unsigned.email);
		expect(grantMail?.text).toContain('https://trust.example/en/request\n');
		expect(grantMail?.subject).toContain('Acme Test');
		expect(acceptanceMail?.text).toContain('https://trust.example/de/request?resume=1');
		expect(acceptanceMail?.subject).toContain('Acme Test');
	});
});

describe('expiringSoon', () => {
	it('lists a grant the reminder job has already written to', async () => {
		// The tile counts what is expiring; the job counts what is expiring and
		// unreminded. Sharing one predicate is the point — a tile that called the
		// job's own set would under-report by exactly the grants it had warned
		// about, which is the reading spec §8.1 warns against.
		const { grantId } = await seed({ expiresAt: days(3) });
		await db
			.update(accessGrant)
			.set({ expiryReminderSentAt: new Date() })
			.where(eq(accessGrant.id, grantId));

		const all = await expiringSoon(db, { days: REMINDER_DAYS });
		const unreminded = await expiringSoon(db, { days: REMINDER_DAYS, unremindedOnly: true });

		expect(all.map((row) => row.grantId)).toContain(grantId);
		expect(unreminded.map((row) => row.grantId)).not.toContain(grantId);
	});

	it('excludes a grant that has already lapsed, and one outside the window', async () => {
		// "Expiring" is a live grant inside the window. A lapsed one is not a
		// warning, it is history; one 30 days out is not yet news.
		const lapsed = await seed({ expiresAt: days(-1) });
		const distant = await seed({ expiresAt: days(30) });

		const ids = (await expiringSoon(db, { days: REMINDER_DAYS })).map((row) => row.grantId);

		expect(ids).not.toContain(lapsed.grantId);
		expect(ids).not.toContain(distant.grantId);
	});

	it('excludes a revoked grant, and a purged requester', async () => {
		// Both are rows the reminder job already refuses, and the tile must
		// refuse them too: a revoked grant is over, and a purged requester's
		// email column no longer names them.
		const revoked = await seed({ expiresAt: days(2), revoked: true });
		const purged = await seed({ expiresAt: days(2) });
		await db
			.update(requester)
			.set({ purgedAt: new Date() })
			.where(eq(requester.id, purged.requesterId));

		const ids = (await expiringSoon(db, { days: REMINDER_DAYS })).map((row) => row.grantId);

		expect(ids).not.toContain(revoked.grantId);
		expect(ids).not.toContain(purged.grantId);
	});
});
