import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrantAcceptance,
	auditEvent,
	ndaAcceptance,
	outboundEmail
} from '../../src/lib/server/db/schema';
import { acceptAgreement, VersionNotOfAgreement } from '../../src/lib/server/nda/accept';
import { SeededRows, seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { failingInsert } from '../helpers/failing-insert';

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
const seeded = new SeededRows();

beforeAll(async () => {
	useTestConfig({ STAFF_NOTIFICATION_EMAIL: 'staff@accept.example' });
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);
});

afterAll(async () => {
	await cleanUpMail();
	if (seeded.requesters.length > 0) {
		const acceptances = await db
			.select({ id: ndaAcceptance.id })
			.from(ndaAcceptance)
			.where(inArray(ndaAcceptance.requesterId, seeded.requesters));
		const ids = acceptances.map((row) => row.id);
		if (ids.length > 0) {
			await db
				.delete(accessGrantAcceptance)
				.where(inArray(accessGrantAcceptance.acceptanceId, ids));
			await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.id, ids));
		}
	}
	await seeded.cleanUp(db);
	await close();
});

/** A requester owing one agreement through an inert grant. */
async function owing() {
	const agreement = await seedAgreement(db, {
		slug: `accept-${randomUUID().slice(0, 8)}`,
		locales: ['de', 'en']
	});
	seeded.templates.push(agreement.templateId);
	const email = `signer-${randomUUID()}@accept.example`;
	const requesterId = await seedRequester(db, { email });
	seeded.requesters.push(requesterId);
	seeded.grants.push(await seedInertGrant(db, { requesterId, requires: [agreement.templateId] }));
	return { ...agreement, requesterId, email };
}

function accept(
	handle: Db,
	input: { requesterId: string; templateId: string; versionId: string; sha256: string }
) {
	return acceptAgreement(handle, { ...input, typedName: 'A Signer', locale: 'de', origin: {} });
}

describe('acceptAgreement', () => {
	it('refuses a version of another agreement than the one in the URL', async () => {
		// A requester owing A posts B's version to A's page: `agreementOwed(A)`
		// passes, and without this the acceptance of B would be recorded and
		// activate whatever B gates, with a log row naming A.
		const a = await owing();
		const b = await owing();

		await expect(
			accept(db, {
				requesterId: a.requesterId,
				templateId: a.templateId,
				versionId: b.versionId,
				sha256: b.sha256
			})
		).rejects.toBeInstanceOf(VersionNotOfAgreement);

		expect(
			await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.requesterId, a.requesterId))
		).toHaveLength(0);
	});

	it('records the acceptance, its signed record and both copies of the mail together', async () => {
		const a = await owing();

		const { acceptanceId, created } = await accept(db, a);
		expect(created).toBe(true);

		const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		expect(row!.recordPdfKey).not.toBeNull();
		const mails = await db
			.select({ to: outboundEmail.to })
			.from(outboundEmail)
			.where(eq(outboundEmail.template, 'nda_record'));
		expect(mails.map((mail) => mail.to)).toEqual(
			expect.arrayContaining([a.email, 'staff@accept.example'])
		);

		// The same acceptance again records, renders and mails nothing more.
		expect((await accept(db, a)).created).toBe(false);
		const events = await db
			.select({ id: auditEvent.id })
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.subjectId, acceptanceId),
					eq(auditEvent.action, 'nda_acceptance.recorded')
				)
			);
		expect(events).toHaveLength(1);
		expect(await db.select().from(outboundEmail).where(eq(outboundEmail.to, a.email))).toHaveLength(
			1
		);
	});

	it('records no acceptance whose record mail could not be queued', async () => {
		const a = await owing();

		await expect(accept(failingInsert(db, outboundEmail), a)).rejects.toThrow();

		expect(
			await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.requesterId, a.requesterId))
		).toHaveLength(0);
	});
});
