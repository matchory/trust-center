import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listExpiringContent } from '../../src/lib/server/content/expiry';
import { sendContentReminders } from '../../src/lib/server/content/reminders';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	certification,
	document,
	documentFile,
	documentTranslation,
	expiryReminder,
	outboundEmail,
	staffUser
} from '../../src/lib/server/db/schema';
import { enrichEvent } from '../../src/lib/server/egress/enrich';
import { seedDocument, SeededRows } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';

const NOW = new Date('2026-06-01T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const OPTIONS = { locales: ['de', 'en'], defaultLocale: 'en', baseUrl: 'https://trust.example' };

let db: Db;
let close: () => Promise<void>;
const seeded = new SeededRows();
const certifications: string[] = [];
const staff: string[] = [];

const remind = (now = NOW) => sendContentReminders(db, { ...OPTIONS, now });

async function person(role: 'admin' | 'approver' | 'contributor', disabled = false) {
	const email = `${role}-${randomUUID()}@staff.example`;
	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email,
			name: `The ${role}`,
			role,
			disabledAt: disabled ? new Date() : null
		})
		.returning({ id: staffUser.id });
	staff.push(row!.id);
	return { id: row!.id, email };
}

async function certificate(
	values: Partial<typeof certification.$inferInsert> & { validUntil: Date }
): Promise<string> {
	const [row] = await db
		.insert(certification)
		.values({ slug: `exp-${randomUUID()}`, framework: 'ISO 27001', published: true, ...values })
		.returning({ id: certification.id });
	certifications.push(row!.id);
	return row!.id;
}

async function policy(ownerStaffId: string | null, status: 'draft' | 'published' = 'published') {
	const slug = `exp-${randomUUID()}`;
	const id = await seedDocument(db, { slug, tier: 'nda', status, file: false });
	const [row] = await db
		.update(document)
		.set({ ownerStaffId })
		.where(eq(document.id, id))
		.returning({ categoryId: document.categoryId });
	seeded.documents.push(id);
	seeded.categories.push(row!.categoryId);
	await db.insert(documentTranslation).values({ documentId: id, locale: 'en', title: 'Pentest' });
	return id;
}

async function file(
	documentId: string,
	values: { version: number; validUntil: Date; isCurrent?: boolean; locale?: string }
) {
	const [row] = await db
		.insert(documentFile)
		.values({
			documentId,
			locale: 'de',
			storageKey: `exp-${randomUUID()}`,
			sha256: 'a'.repeat(64),
			sizeBytes: 1,
			filename: 'pentest.pdf',
			contentType: 'application/pdf',
			isCurrent: true,
			...values
		})
		.returning({ id: documentFile.id });
	return row!.id;
}

const mailsTo = (email: string) =>
	db.select().from(outboundEmail).where(eq(outboundEmail.to, email));

const eventsOf = (subjectId: string) =>
	db
		.select()
		.from(auditEvent)
		.where(
			and(
				eq(auditEvent.subjectId, subjectId),
				inArray(auditEvent.action, [
					'certification.expiring',
					'certification.expired',
					'document.expiring',
					'document.expired'
				])
			)
		)
		.orderBy(auditEvent.seq);

const listed = async (now = NOW) =>
	(await listExpiringContent(db, { ...OPTIONS, now })).map((item) => item.subjectId);

async function cleanUp() {
	await db.delete(expiryReminder);
	if (certifications.length > 0) {
		await db.delete(certification).where(inArray(certification.id, certifications));
	}
	await seeded.cleanUp(db);
	if (staff.length > 0) {
		const people = await db.select().from(staffUser).where(inArray(staffUser.id, staff));
		await db.delete(outboundEmail).where(
			inArray(
				outboundEmail.to,
				people.map((row) => row.email)
			)
		);
		await db.delete(staffUser).where(inArray(staffUser.id, staff));
	}
	for (const list of [certifications, staff, seeded.documents, seeded.categories]) list.length = 0;
}

beforeAll(() => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

beforeEach(cleanUp);

afterAll(async () => {
	await cleanUp();
	await close();
});

describe('reminders of content that expires', () => {
	it('go to the owner once for each threshold', async () => {
		const owner = await person('approver');
		const admin = await person('admin');
		const id = await certificate({ validUntil: at(90), ownerStaffId: owner.id });

		for (const [day, mails] of [
			[0, 0],
			[30, 1],
			[30.25, 1],
			[59, 1],
			[60, 2],
			[82, 2],
			[83, 3],
			[89.9, 3],
			[91, 4],
			[400, 4]
		] as const) {
			await remind(at(day));
			expect(await mailsTo(owner.email), `day ${day}`).toHaveLength(mails);
		}

		expect(await mailsTo(admin.email)).toEqual([]);
		expect(await eventsOf(id)).toMatchObject(
			[60, 30, 7, 0].map((daysBefore) => ({
				action: daysBefore === 0 ? 'certification.expired' : 'certification.expiring',
				meta: { name: 'ISO 27001', validUntil: '2026-08-30', daysBefore }
			}))
		);
	});

	it('are sent once for an item found late, not once per threshold passed', async () => {
		const owner = await person('approver');
		const id = await certificate({ validUntil: at(5), ownerStaffId: owner.id });

		await remind();
		await remind(at(1));

		expect(await mailsTo(owner.email)).toHaveLength(1);
		expect((await eventsOf(id)).map((row) => row.meta)).toEqual([
			expect.objectContaining({ daysBefore: 7 })
		]);
	});

	it('are sent once when two runs overlap', async () => {
		const owner = await person('approver');
		await certificate({ validUntil: at(5), ownerStaffId: owner.id });

		await Promise.all([remind(), remind(), remind()]);

		expect(await mailsTo(owner.email)).toHaveLength(1);
	});

	it('are sent by the next run when a mail could not be queued', async () => {
		const owner = await person('approver');
		const id = await certificate({ validUntil: at(5), ownerStaffId: owner.id });
		await db.execute(
			sql`ALTER TABLE outbound_email ADD CONSTRAINT refuse_mail CHECK (false) NOT VALID`
		);
		try {
			await expect(remind()).rejects.toThrow();
		} finally {
			await db.execute(sql`ALTER TABLE outbound_email DROP CONSTRAINT refuse_mail`);
		}
		expect(await eventsOf(id)).toEqual([]);

		await remind();

		expect(await mailsTo(owner.email)).toHaveLength(1);
		expect(await eventsOf(id)).toHaveLength(1);
	});

	it('call nothing expired on its last valid day', async () => {
		const owner = await person('approver');
		const validUntil = new Date('2027-08-30T00:00:00Z');
		const id = await certificate({ validUntil, ownerStaffId: owner.id });
		const actions = async () => (await eventsOf(id)).map((event) => event.action);

		await remind(new Date('2027-08-25T12:00:00Z'));
		await remind(new Date('2027-08-30T00:05:00Z'));
		await remind(new Date('2027-08-30T23:55:00Z'));
		expect(await actions()).toEqual(['certification.expiring']);

		await remind(new Date('2027-08-31T00:05:00Z'));
		expect(await actions()).toEqual(['certification.expiring', 'certification.expired']);
		expect(await mailsTo(owner.email)).toHaveLength(2);
	});

	it('are sent once for what had already expired, also when it is published again', async () => {
		const owner = await person('approver');
		const id = await certificate({ validUntil: at(-400), ownerStaffId: owner.id });
		const documentId = await policy(owner.id);
		const fileId = await file(documentId, { version: 1, validUntil: at(-1) });
		const publish = (published: boolean) =>
			db.update(certification).set({ published }).where(eq(certification.id, id));

		await Promise.all([remind(), remind()]);
		await publish(false);
		await remind(at(1));
		await publish(true);
		await remind(at(2));

		const mails = await mailsTo(owner.email);
		expect(mails).toHaveLength(1);
		expect(mails[0]!.payload).toMatchObject({
			items: [
				{ title: 'ISO 27001', kind: 'expired', date: '2025-04-27' },
				{ title: 'Pentest (German)', kind: 'expired', date: '2026-05-31' }
			]
		});
		const [event] = await eventsOf(id);
		expect(await eventsOf(id)).toHaveLength(1);
		expect(await eventsOf(fileId)).toMatchObject([{ action: 'document.expired' }]);
		expect(
			await enrichEvent(db, event!, { baseUrl: 'https://trust.example', locale: 'en' })
		).toMatchObject({
			model: {
				summary: 'ISO 27001 expired on 2025-04-27',
				link: `https://trust.example/en/admin/certifications/${id}`
			}
		});
	});

	it('leave no row behind for an end date that was changed after it passed', async () => {
		const id = await certificate({ validUntil: at(-1) });
		await remind();
		await db
			.update(certification)
			.set({ validUntil: at(365) })
			.where(eq(certification.id, id));
		await remind(at(1));
		expect(await db.select().from(expiryReminder).where(eq(expiryReminder.subjectId, id))).toEqual(
			[]
		);
	});

	it('start over for a renewed certificate and for a replaced file', async () => {
		const owner = await person('approver');
		const id = await certificate({ validUntil: at(5), ownerStaffId: owner.id });
		const documentId = await policy(owner.id);
		const first = await file(documentId, { version: 1, validUntil: at(5) });
		await remind();

		await db
			.update(certification)
			.set({ validUntil: at(6) })
			.where(eq(certification.id, id));
		await db.update(documentFile).set({ isCurrent: false }).where(eq(documentFile.id, first));
		const second = await file(documentId, { version: 2, validUntil: at(5) });
		await remind();

		expect(await eventsOf(id)).toHaveLength(2);
		expect(await eventsOf(first)).toHaveLength(1);
		expect(await eventsOf(second)).toHaveLength(1);
		expect(await mailsTo(owner.email)).toHaveLength(2);
	});

	it.each([
		['nobody owns the item', null],
		['the owner is disabled', 'disabled'],
		['the owner may no longer open the console', 'contributor']
	] as const)('go to every active admin when %s', async (_case, kind) => {
		const owner =
			kind === null
				? null
				: await person(kind === 'disabled' ? 'approver' : kind, kind === 'disabled');
		const admins = [await person('admin'), await person('admin')];
		const gone = await person('admin', true);
		const bystander = await person('approver');
		await certificate({ validUntil: at(5), ownerStaffId: owner?.id ?? null });

		await remind();

		for (const admin of admins) expect(await mailsTo(admin.email)).toHaveLength(1);
		for (const other of [gone, bystander, ...(owner ? [owner] : [])]) {
			expect(await mailsTo(other.email)).toEqual([]);
		}
	});

	it('are one mail per person, naming every item, its end and its editor', async () => {
		const owner = await person('approver');
		const id = await certificate({ validUntil: at(5), ownerStaffId: owner.id });
		const documentId = await policy(owner.id);
		await file(documentId, { version: 1, validUntil: at(20) });

		await remind();

		const mails = await mailsTo(owner.email);
		expect(mails).toHaveLength(1);
		expect(mails[0]).toMatchObject({ template: 'staff_content_attention', locale: 'en' });
		expect(mails[0]!.payload).toEqual({
			url: 'https://trust.example/en/admin/attention',
			items: [
				{
					title: 'ISO 27001',
					url: `https://trust.example/en/admin/certifications/${id}`,
					kind: 'expiring',
					date: '2026-06-06'
				},
				{
					title: 'Pentest (German)',
					url: `https://trust.example/en/admin/documents/${documentId}`,
					kind: 'expiring',
					date: '2026-06-21'
				}
			]
		});
	});

	it('record the event with nobody to mail, for the webhooks', async () => {
		const documentId = await policy(null);
		const fileId = await file(documentId, { version: 3, validUntil: at(5) });

		await remind();

		const [event] = await eventsOf(fileId);
		expect(event).toMatchObject({
			action: 'document.expiring',
			actorType: 'system',
			subjectType: 'document_file',
			meta: { name: 'Pentest', documentId, locale: 'de', version: 3, daysBefore: 7 }
		});
		const outcome = await enrichEvent(db, event!, {
			baseUrl: 'https://trust.example',
			locale: 'en'
		});
		expect(outcome).toMatchObject({
			kind: 'model',
			model: {
				summary: 'Pentest expires on 2026-06-06',
				link: `https://trust.example/en/admin/documents/${documentId}`,
				verified: true
			}
		});
	});
});

describe('the list of expiring content', () => {
	it('holds what visitors can see that has expired or will within 60 days, earliest first', async () => {
		const documentId = await policy(null);
		const old = await file(documentId, { version: 1, validUntil: at(-90), isCurrent: false });
		const current = await file(documentId, { version: 2, validUntil: at(10) });
		const otherLanguage = await file(documentId, { version: 1, validUntil: at(1), locale: 'fr' });
		const draft = await file(await policy(null, 'draft'), { version: 1, validUntil: at(1) });
		const expired = await certificate({ validUntil: at(-400) });
		const soon = await certificate({ validUntil: at(60) });
		const later = await certificate({ validUntil: at(61) });
		const withdrawn = await certificate({ validUntil: at(1), published: false });
		const upcoming = await certificate({ validFrom: at(2), validUntil: at(30) });

		const ids = await listed();

		expect(
			ids.filter((id) =>
				[old, current, otherLanguage, draft, expired, soon, later, withdrawn, upcoming].includes(id)
			)
		).toEqual([expired, current, soon]);
	});

	it('lets go of a certificate once it is renewed', async () => {
		const id = await certificate({ validUntil: at(-1) });
		expect(await listed()).toContain(id);

		await db
			.update(certification)
			.set({ validUntil: at(365) })
			.where(eq(certification.id, id));

		expect(await listed()).not.toContain(id);
	});
});
