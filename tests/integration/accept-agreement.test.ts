import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantAcceptance,
	auditEvent,
	ndaAcceptance,
	outboundEmail
} from '../../src/lib/server/db/schema';
import { acceptAgreement, VersionNotOfAgreement } from '../../src/lib/server/nda/accept';
import {
	createTemplate,
	createVersion,
	publishVersion,
	setVersionBody
} from '../../src/lib/server/nda/templates';
import { runPdfJob } from '../../src/lib/server/pdf/pool';
import { getStorage } from '../../src/lib/server/storage';
import {
	gateGrantBehind,
	SeededRows,
	seedAgreement,
	seedInertGrant,
	seedRequester
} from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';
import { queuedMailCleanup } from '../helpers/db';
import { drawnText } from '../helpers/pdf';

vi.mock('../../src/lib/server/pdf/pool', async (importActual) => {
	const actual = await importActual<typeof import('../../src/lib/server/pdf/pool')>();
	return { ...actual, runPdfJob: vi.fn(actual.runPdfJob) };
});

let db: Db;
let close: () => Promise<void>;
let cleanUpMail: () => Promise<void>;
const seeded = new SeededRows();

beforeAll(async () => {
	useTestConfig({ STAFF_NOTIFICATION_EMAIL: 'staff@accept.example' });
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	cleanUpMail = await queuedMailCleanup(db);
});

afterEach(() => {
	vi.restoreAllMocks();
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
	const grantId = await seedInertGrant(db, { requesterId, requires: [agreement.templateId] });
	seeded.grants.push(grantId);
	const gate = await gateGrantBehind(db, { grantId, templateId: agreement.templateId });
	seeded.groups.push(gate.groupId);
	seeded.documents.push(gate.documentId);
	seeded.categories.push(gate.categoryId);
	return { ...agreement, requesterId, grantId, email };
}

function accept(
	handle: Db,
	input: { requesterId: string; templateId: string; versionId: string; sha256: string }
) {
	return acceptAgreement(handle, { ...input, typedName: 'A Signer', locale: 'de', origin: {} });
}

describe('acceptAgreement', () => {
	it('refuses a version of another agreement than the one in the URL', async () => {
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

	it('records the acceptance once, then its record and both copies of the mail', async () => {
		const a = await owing();

		const { acceptanceId, created } = await accept(db, a);
		expect(created).toBe(true);
		expect((await accept(db, a)).created).toBe(false);

		await recordOf(acceptanceId);
		expect(await mailsNaming(a.email)).toEqual([a.email, 'staff@accept.example']);
		const events = await db
			.select({ action: auditEvent.action })
			.from(auditEvent)
			.where(inArray(auditEvent.subjectId, [acceptanceId, a.grantId]))
			.orderBy(auditEvent.seq);
		expect(events.map((event) => event.action)).toEqual([
			'nda_acceptance.recorded',
			'access_grant.activated'
		]);
	});

	it('makes one record and one set of mails of a form submitted twice at once', async () => {
		const a = await owing();

		const outcomes = await Promise.all([accept(db, a), accept(db, a)]);

		expect(outcomes.map((outcome) => outcome.created).sort()).toEqual([false, true]);
		await recordOf(outcomes[0]!.acceptanceId);
		expect(await mailsNaming(a.email)).toEqual([a.email, 'staff@accept.example']);
	});

	it.each(['drawn', 'stored'])(
		'starts the access and holds no connection while the record is being %s',
		async (phase) => {
			const a = await owing();
			const { promise: gate, resolve: open } = Promise.withResolvers<void>();
			const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
			if (phase === 'drawn') {
				const { runPdfJob: draw } = await vi.importActual<
					typeof import('../../src/lib/server/pdf/pool')
				>('../../src/lib/server/pdf/pool');
				vi.mocked(runPdfJob).mockImplementationOnce(async (job, options) => {
					reach();
					await gate;
					return draw(job, options);
				});
			} else {
				const storage = getStorage();
				const put = storage.put.bind(storage);
				vi.spyOn(storage, 'put').mockImplementationOnce(async (key, data) => {
					reach();
					await gate;
					return put(key, data);
				});
			}

			const one = createDb(process.env.TEST_DATABASE_URL!, { max: 1 });
			try {
				const accepted = accept(one.db, a);
				await reached;
				const seen = one.db
					.select({ key: ndaAcceptance.recordPdfKey, expiresAt: accessGrant.expiresAt })
					.from(ndaAcceptance)
					.innerJoin(accessGrant, eq(accessGrant.requesterId, ndaAcceptance.requesterId))
					.where(eq(ndaAcceptance.requesterId, a.requesterId));
				const late = new Promise((resolve) => setTimeout(resolve, 5_000, 'no free connection'));
				expect(await Promise.race([seen, late])).toEqual([
					{ key: null, expiresAt: expect.any(Date) }
				]);
				expect(await mailsNaming(a.email)).toEqual([]);

				open();
				await recordOf((await accepted).acceptanceId);
			} finally {
				open();
				await one.close();
			}
		}
	);

	it('keeps the acceptance whose record cannot be drawn', async () => {
		const a = await owing();
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(runPdfJob).mockRejectedValueOnce(new Error('no fonts'));

		const { acceptanceId, created } = await accept(db, a);

		expect(created).toBe(true);
		await expect.poll(() => log.mock.calls.length).toBe(1);
		expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
			scope: 'acceptance-records',
			acceptanceIds: [acceptanceId],
			message: 'no fonts'
		});
		const [row] = await db.select().from(ndaAcceptance).where(eq(ndaAcceptance.id, acceptanceId));
		expect(row!.recordPdfKey).toBeNull();
		expect(await mailsNaming(a.email)).toEqual([]);
	});

	it('draws the text that was accepted, whatever language the page is in', async () => {
		const templateId = await createTemplate(db, { slug: `accept-${randomUUID().slice(0, 8)}` });
		seeded.templates.push(templateId);
		const { versionId } = await createVersion(db, templateId);
		await setVersionBody(db, versionId, 'de', 'Der deutsche Text.');
		const { sha256 } = await setVersionBody(db, versionId, 'en', 'The English text.');
		await publishVersion(db, versionId, ['de', 'en']);
		const requesterId = await seedRequester(db, { email: `signer-${randomUUID()}@accept.example` });
		seeded.requesters.push(requesterId);

		const { acceptanceId } = await accept(db, { requesterId, templateId, versionId, sha256 });

		const text = await drawnText(await recordOf(acceptanceId));
		expect(text).toContain('The English text.');
		expect(text).toContain(sha256);
	});
});

async function recordOf(acceptanceId: string): Promise<Uint8Array> {
	let key: string | null = null;
	await expect
		.poll(
			async () => {
				const [row] = await db
					.select({ key: ndaAcceptance.recordPdfKey })
					.from(ndaAcceptance)
					.where(eq(ndaAcceptance.id, acceptanceId));
				return (key = row!.key);
			},
			{ timeout: 15_000 }
		)
		.not.toBeNull();
	return new Uint8Array(await new Response(await getStorage().stream(key!)).arrayBuffer());
}

/** Who gets a copy of the record that goes to `email`: both rows name the same object. */
async function mailsNaming(email: string): Promise<string[]> {
	const rows = await db
		.select({ to: outboundEmail.to, payload: outboundEmail.payload })
		.from(outboundEmail)
		.where(eq(outboundEmail.template, 'nda_record'));
	const keyOf = (row: (typeof rows)[number]) =>
		(row.payload as { attachments?: { storageKey: string }[] }).attachments?.[0]?.storageKey;
	const own = rows.filter((row) => row.to === email).map(keyOf);
	return rows
		.filter((row) => own.includes(keyOf(row)))
		.map((row) => row.to)
		.sort();
}
