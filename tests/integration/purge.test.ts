import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester,
	requesterSession,
	staffUser
} from '../../src/lib/server/db/schema';
import {
	createRequesterSession,
	getRequesterForAdmin,
	upsertRequester
} from '../../src/lib/server/identity/requester';
import { drainOutbox, enqueueEmail } from '../../src/lib/server/mail/queue';
import { createSmtpMailer } from '../../src/lib/server/mail/smtp';
import { recordAcceptance, validAcceptance } from '../../src/lib/server/nda/acceptance';
import { storeRecord } from '../../src/lib/server/nda/record';
import { closeErasedRequests } from '../../src/lib/server/access/erasure';
import { getRequestForAdmin, listRequestsForAdmin } from '../../src/lib/server/access/queue';
import { purgeRequester } from '../../src/lib/server/purge';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { seedAgreement, seedRule } from '../setup/fixtures';
import { refusingSmtpServer } from '../helpers/smtp-refusal';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';
import { MAIL_CONTEXT } from '../helpers/mail-context';

const LOCALES = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));

	const [row] = await db
		.insert(staffUser)
		.values({
			oidcSub: `sub-${randomUUID()}`,
			email: `staff-${randomUUID()}@example.test`,
			name: 'Purge Fixture',
			role: 'admin'
		})
		.returning({ id: staffUser.id });

	staffUserId = row!.id;
});

afterAll(async () => {
	await removeAgreements();
	await close();
});

const agreements: string[] = [];

/** Only this file's, children first: another file's grant may still name a template. */
async function removeAgreements(): Promise<void> {
	const versions = db
		.select({ id: ndaTemplateVersion.id })
		.from(ndaTemplateVersion)
		.where(inArray(ndaTemplateVersion.templateId, agreements));
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.versionId, versions));
	await db.delete(ndaTemplateVersion).where(inArray(ndaTemplateVersion.templateId, agreements));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, agreements));
	agreements.length = 0;
}

async function person(): Promise<{ id: string; email: string }> {
	const email = `person-${randomUUID()}@acme.example`;
	const row = await upsertRequester(db, { email, name: 'A Person', company: 'Acme', locale: 'de' });
	return { id: row.id, email };
}

const noStorage = createLocalStorage('./data/storage');

describe('purgeRequester', () => {
	it('blanks the personal columns but keeps the row', async () => {
		const { id } = await person();

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

		const [after] = await db.select().from(requester).where(eq(requester.id, id));
		expect(after).toBeDefined();
		expect(after!.purgedAt).not.toBeNull();
		expect(after!.email).not.toContain('acme.example');
		expect(after!.name).toBe('');
		expect(after!.company).toBe('');
		expect(after!.companyDomain).toBe('');
	});

	it('pseudonymizes the requester audit events without deleting them', async () => {
		const { id } = await person();

		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'requester', id },
			subjectType: 'document_file',
			subjectId: randomUUID(),
			ip: '203.0.113.5',
			ua: 'Mozilla/5.0'
		});

		const before = await db.select().from(auditEvent).where(eq(auditEvent.actorId, id));
		expect(before).toHaveLength(1);

		const result = await purgeRequester(db, {
			requesterId: id,
			staffUserId,
			ip: null,
			storage: noStorage
		});
		expect(result.eventsPseudonymized).toBe(1);

		const [event] = await db.select().from(auditEvent).where(eq(auditEvent.id, before[0]!.id));

		expect(event).toBeDefined();
		expect(event!.action).toBe('document.downloaded');
		expect(event!.actorId).toBeNull();
		expect(event!.ip).toBeNull();
		expect(event!.ua).toBeNull();
	});

	it('clears the address recorded before the person had proven anything', async () => {
		const { id } = await person();
		const [request] = await db
			.insert(accessRequest)
			.values({ requesterId: id, status: 'pending' })
			.returning({ id: accessRequest.id });

		const subjects = [
			{ action: 'requester.sign_in_requested', subjectType: 'requester', subjectId: id },
			{
				action: 'access_request.submitted',
				subjectType: 'access_request',
				subjectId: request!.id
			}
		];
		for (const subject of subjects) {
			await recordEvent(db, {
				...subject,
				actor: { type: 'system', id: null },
				ip: '203.0.113.9',
				ua: 'Mozilla/5.0'
			});
		}
		const other = await person();
		await recordEvent(db, {
			action: 'requester.sign_in_requested',
			actor: { type: 'system', id: null },
			subjectType: 'requester',
			subjectId: other.id,
			ip: '203.0.113.10',
			ua: 'Mozilla/5.0'
		});
		await recordEvent(db, {
			action: 'access_grant.revoked',
			actor: { type: 'staff', id: staffUserId },
			subjectType: 'requester',
			subjectId: id,
			ip: '198.51.100.7'
		});

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

		const about = (subjectId: string) =>
			db
				.select({ action: auditEvent.action, ip: auditEvent.ip, ua: auditEvent.ua })
				.from(auditEvent)
				.where(eq(auditEvent.subjectId, subjectId));

		const mine = [...(await about(id)), ...(await about(request!.id))];
		const cleared = mine.filter((row) => row.action !== 'access_grant.revoked');
		expect(cleared.map((row) => row.action).sort()).toEqual([
			'access_request.closed',
			'access_request.submitted',
			'requester.purged',
			'requester.sign_in_requested'
		]);
		for (const row of cleared) {
			expect(row.ip, row.action).toBeNull();
			expect(row.ua, row.action).toBeNull();
		}

		expect(mine.find((row) => row.action === 'access_grant.revoked')!.ip).toBe('198.51.100.7');
		expect((await about(other.id))[0]!.ip).toBe('203.0.113.10');
	});

	it('closes the requests nobody decided, by name of who erased, and leaves the others', async () => {
		const { id } = await person();
		const [pending, asked, approved] = await db
			.insert(accessRequest)
			.values([
				{ requesterId: id, status: 'pending' },
				{ requesterId: id, status: 'info_requested' },
				{ requesterId: id, status: 'approved', decidedAt: new Date('2026-01-01') }
			])
			.returning({ id: accessRequest.id });
		const mails = await db.$count(outboundEmail);

		await purgeRequester(db, {
			requesterId: id,
			staffUserId,
			ip: '198.51.100.7',
			storage: noStorage
		});

		for (const { id: requestId } of [pending!, asked!]) {
			const detail = await getRequestForAdmin(db, requestId);
			expect(detail).toMatchObject({
				status: 'denied',
				decidedByStaffId: staffUserId,
				closedByErasure: true
			});
			const listed = (await listRequestsForAdmin(db)).find((row) => row.id === requestId);
			expect(listed!.closedByErasure).toBe(true);
			const person = (await getRequesterForAdmin(db, id))!;
			expect(person.requests.find((row) => row.id === requestId)!.closedByErasure).toBe(true);
			const events = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, requestId));
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({
				action: 'access_request.closed',
				actorType: 'staff',
				actorId: staffUserId,
				ip: '198.51.100.7',
				meta: {}
			});
		}

		expect(await getRequestForAdmin(db, approved!.id)).toMatchObject({
			status: 'approved',
			decidedAt: new Date('2026-01-01'),
			closedByErasure: false
		});
		expect(await db.$count(auditEvent, eq(auditEvent.subjectId, approved!.id))).toBe(0);
		expect(await db.$count(outboundEmail)).toBe(mails);
	});

	it('a request an earlier version let staff decide after the erasure keeps its decision', async () => {
		const { id } = await person();
		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });
		const late = await db
			.insert(accessRequest)
			.values(
				(['approved', 'denied'] as const).map((status) => ({
					requesterId: id,
					status,
					decidedAt: new Date(Date.now() + 1000),
					decidedByStaffId: staffUserId
				}))
			)
			.returning({ id: accessRequest.id });

		for (const { id: requestId } of late) {
			expect((await getRequestForAdmin(db, requestId))!.closedByErasure).toBe(false);
		}
	});

	it('the sweep closes a request an earlier version left open, once, and no living person’s', async () => {
		const erased = await person();
		const living = await person();
		await purgeRequester(db, {
			requesterId: erased.id,
			staffUserId,
			ip: null,
			storage: noStorage
		});
		const [stuck, waiting] = await db
			.insert(accessRequest)
			.values([
				{ requesterId: erased.id, status: 'pending' },
				{ requesterId: living.id, status: 'pending' }
			])
			.returning({ id: accessRequest.id });

		await closeErasedRequests(db);
		await closeErasedRequests(db);

		expect(await getRequestForAdmin(db, stuck!.id)).toMatchObject({
			status: 'denied',
			decidedByStaffId: staffUserId,
			closedByErasure: true
		});
		const events = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, stuck!.id));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ action: 'access_request.closed', actorType: 'system' });
		expect((await getRequestForAdmin(db, waiting!.id))!.status).toBe('pending');
	});

	it('writes its own audit event, as spec §10 requires', async () => {
		const { id } = await person();

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

		const events = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'requester.purged'), eq(auditEvent.subjectId, id)));

		expect(events).toHaveLength(1);
		expect(events[0]!.actorId).toBe(staffUserId);
	});

	it('revokes every session and clears queued mail', async () => {
		const { id, email } = await person();
		await createRequesterSession(db, { requesterId: id, ttlHours: 24 });
		await enqueueEmail(db, {
			to: email,
			template: 'request_approved',
			locale: 'de',
			payload: { url: 'https://example.test' }
		});

		const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
		expect(queued).toBeDefined();

		await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

		const revoked = await db
			.select()
			.from(requesterSession)
			.where(and(eq(requesterSession.requesterId, id), isNotNull(requesterSession.revokedAt)));

		expect(revoked.length).toBeGreaterThan(0);

		expect(await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))).toHaveLength(
			0
		);

		const [mail] = await db.select().from(outboundEmail).where(eq(outboundEmail.id, queued!.id));
		expect(mail).toBeDefined();
		expect(mail!.to).toBe('');
		expect(mail!.status).toBe('failed');
	});

	it('leaves no trace of the address in a mail whose send was refused', async () => {
		const { id, email } = await person();
		const smtp = await refusingSmtpServer({
			rcpt: `550 5.1.1 <${email}>: Recipient address rejected: User unknown`
		});

		try {
			await enqueueEmail(db, {
				to: email,
				template: 'request_approved',
				locale: 'de',
				payload: { url: 'https://example.test' }
			});
			const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
			await db
				.update(outboundEmail)
				.set({ attempts: 4, nextAttemptAt: new Date(Date.now() - 1000) })
				.where(eq(outboundEmail.id, queued!.id));

			await drainOutbox(db, {
				limit: 50,
				mailer: createSmtpMailer(smtp.url),
				from: 'trust@test.invalid',
				storage: noStorage,
				context: MAIL_CONTEXT
			});

			const [failed] = await db
				.select()
				.from(outboundEmail)
				.where(eq(outboundEmail.id, queued!.id));
			expect(failed!.status).toBe('failed');
			expect(failed!.lastError).toBe('recipient_rejected (550 5.1.1)');

			await purgeRequester(db, { requesterId: id, staffUserId, ip: null, storage: noStorage });

			const [after] = await db.select().from(outboundEmail).where(eq(outboundEmail.id, queued!.id));
			const localPart = email.split('@')[0]!;
			expect(JSON.stringify(after)).not.toContain(localPart);
		} finally {
			await smtp.close();
		}
	});

	it('cannot be used to delete an audit event', async () => {
		await expect(db.delete(auditEvent)).rejects.toThrow();
	});
});

describe('purging a signatory', () => {
	let storage: StorageAdapter;
	let requesterId: string;
	let colleagueId: string;
	let email: string;
	let templateId: string;
	let versionId: string;
	let bodySha: string;
	let acceptanceId: string;
	let recordKey: string;
	let attachmentKey: string;

	beforeEach(async () => {
		storage = createLocalStorage(await mkdtemp(join(tmpdir(), 'purge-record-')));

		await removeAgreements();

		({
			templateId,
			versionId,
			sha256: bodySha
		} = await seedAgreement(db, {
			slug: `mutual-${randomUUID().slice(0, 8)}`,
			locales: LOCALES
		}));
		agreements.push(templateId);

		email = `signatory-${randomUUID()}@acme.example`;
		const signatory = await upsertRequester(db, {
			email,
			name: 'Łukasz Nowak',
			company: 'Acme GmbH',
			locale: 'en'
		});
		requesterId = signatory.id;

		const colleague = await upsertRequester(db, {
			email: `colleague-${randomUUID()}@acme.example`,
			name: 'A Colleague',
			company: 'Acme GmbH',
			locale: 'en'
		});
		colleagueId = colleague.id;

		// `validAcceptance` refuses a domain scope that no auto_approve rule matches.
		await seedRule(db, { pattern: 'acme.example', action: 'auto_approve', tiers: ['request'] });

		({ acceptanceId } = await recordAcceptance(db, {
			requesterId,
			versionId,
			typedName: 'Łukasz Nowak',
			sha256: bodySha,
			ip: '203.0.113.9',
			ua: 'test',
			locales: LOCALES
		}));

		recordKey = await storeRecord(
			db,
			storage,
			acceptanceId,
			new TextEncoder().encode('%PDF-1.7 record')
		);

		attachmentKey = newStorageKey();
		await storage.put(attachmentKey, new TextEncoder().encode('%PDF-1.7 copy'));
		await enqueueEmail(db, {
			to: email,
			template: 'nda_record',
			locale: 'en',
			payload: {
				agreement: 'Mutual NDA',
				attachments: [
					{ filename: 'acceptance.pdf', contentType: 'application/pdf', storageKey: attachmentKey }
				]
			}
		});
	});

	it('blanks the payload of every mail naming this person, not only the address', async () => {
		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage });

		const rows = await db.select().from(outboundEmail).where(eq(outboundEmail.to, ''));
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => Object.keys(row.payload as object).length === 0)).toBe(true);
	});

	it('deletes the record object and nulls the column naming it', async () => {
		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage });

		const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		expect(row?.recordPdfKey).toBeNull();
		expect(await storage.stat(recordKey)).toBeNull();
	});

	it('rolls back when the record cannot be deleted, so a retry still finds it', async () => {
		const failing: StorageAdapter = {
			...storage,
			delete: () => Promise.reject(new Error('store unavailable'))
		};
		await expect(
			purgeRequester(db, { requesterId, staffUserId, ip: null, storage: failing })
		).rejects.toThrow('store unavailable');

		const [kept] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		expect(kept?.recordPdfKey).toBe(recordKey);
		const [person] = await db.select().from(requester).where(eq(requester.id, requesterId));
		expect(person?.purgedAt).toBeNull();
		const purged = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'requester.purged'), eq(auditEvent.subjectId, requesterId)));
		expect(purged).toHaveLength(0);

		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage });
		expect(await storage.stat(recordKey)).toBeNull();
	});

	it('leaves the acceptance identity fields intact', async () => {
		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage });

		const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		expect(row?.typedName).toBe('Łukasz Nowak');
		expect(row?.email).toBe(email);
		expect(row?.company).toBe('Acme GmbH');
		expect(row?.companyDomain).toBe('acme.example');
		expect(row?.templateSha256).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.ip).not.toBeNull();
	});

	it('keeps a domain-scoped colleague covered after one signatory is purged', async () => {
		await purgeRequester(db, { requesterId, staffUserId, ip: null, storage });

		expect(
			await validAcceptance(db, {
				requesterId: colleagueId,
				companyDomain: 'acme.example',
				templateId,
				scope: 'domain',
				locales: LOCALES
			})
		).not.toBeNull();
	});
});
