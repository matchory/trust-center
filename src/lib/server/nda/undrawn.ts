import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { getConfig } from '../config';
import { ndaAcceptance, ndaTemplateBody, ndaTemplateVersion, requester } from '../db/schema';
import { faultFields } from '../fault';
import { unlessPurged } from '../identity/requester';
import { enqueueEmail } from '../mail/queue';
import { onShutdown } from '../shutdown';
import { discardObjects, getStorage, newStorageKey } from '../storage';
import { agreementTitles, recordFilename } from './names';
import { renderRecord } from './record';
import type { Db } from '../db';
import type { StorageAdapter } from '../storage';

/** An erasure clears the key too, so a missing one alone does not say that a record is due. */
const undrawn = and(isNull(ndaAcceptance.recordPdfKey), isNull(requester.purgedAt));

const ago = (seconds: number) => sql`now() - make_interval(secs => ${seconds})`;

/** Until then the process that took the acceptance is drawing it. */
const FIRST_RETRY_S = 60;
const OVERDUE_S = 15 * 60;
const overdue = and(undrawn, lt(ndaAcceptance.acceptedAt, ago(OVERDUE_S)));

/** A shutdown waits for the tick. */
const TICK_MS = 60_000;
const NAMED_IN_LOG = 10;
const LIST_LIMIT = 200;

/**
 * Draws, stores and mails the record of one acceptance; false when that is done already or the
 * person is erased. Nothing is locked meanwhile, so two may draw the same record: the one that saves
 * its key first counts, and the other deletes its object.
 */
export async function drawRecord(
	db: Db,
	storage: StorageAdapter,
	acceptanceId: string,
	locale?: string
): Promise<boolean> {
	const config = getConfig();
	const [signed] = await db
		.select({
			requesterId: ndaAcceptance.requesterId,
			versionId: ndaAcceptance.versionId,
			typedName: ndaAcceptance.typedName,
			email: ndaAcceptance.email,
			company: ndaAcceptance.company,
			acceptedAt: ndaAcceptance.acceptedAt,
			ip: ndaAcceptance.ip,
			sha256: ndaAcceptance.templateSha256,
			templateId: ndaTemplateVersion.templateId,
			version: ndaTemplateVersion.version,
			requesterLocale: requester.locale
		})
		.from(ndaAcceptance)
		.innerJoin(requester, eq(requester.id, ndaAcceptance.requesterId))
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
		.where(and(eq(ndaAcceptance.id, acceptanceId), undrawn));
	if (!signed) return false;

	const texts = await db
		.select({ locale: ndaTemplateBody.locale, bodyMd: ndaTemplateBody.bodyMd })
		.from(ndaTemplateBody)
		.where(
			and(
				eq(ndaTemplateBody.versionId, signed.versionId),
				eq(ndaTemplateBody.sha256, signed.sha256)
			)
		)
		.orderBy(asc(ndaTemplateBody.locale));
	// Several only where languages share one text: then the hash does not tell them apart.
	const text =
		texts.find((row) => row.locale === locale) ??
		texts.find((row) => row.locale === signed.requesterLocale) ??
		texts[0];
	if (!text) throw new Error('the version has no text with the accepted hash');

	const agreement = (await agreementTitles(db, [signed.templateId], text.locale)).get(
		signed.templateId
	)!;
	const bytes = await renderRecord({
		...signed,
		...text,
		title: agreement,
		fontDir: config.ndaFontDir
	});

	const storageKey = newStorageKey();
	await storage.put(storageKey, bytes);

	// A failure here may still have committed, so the object is then left to the storage sweep.
	const named = await unlessPurged(db, signed.requesterId, async (tx) => {
		const [saved] = await tx
			.update(ndaAcceptance)
			.set({ recordPdfKey: storageKey })
			.where(and(eq(ndaAcceptance.id, acceptanceId), isNull(ndaAcceptance.recordPdfKey)))
			.returning({ id: ndaAcceptance.id });
		if (!saved) return false;

		const attachments = [
			{
				filename: recordFilename(agreement, signed.version, text.locale),
				contentType: 'application/pdf',
				storageKey
			}
		];
		const copies = [{ to: signed.email, locale: text.locale }];
		if (config.mail.staffNotificationEmail) {
			copies.push({ to: config.mail.staffNotificationEmail, locale: config.defaultLocale });
		}
		for (const copy of copies) {
			await enqueueEmail(tx, {
				...copy,
				template: 'nda_record',
				payload: { agreement, attachments }
			});
		}
		return true;
	});

	if (!named) await discardObjects(storage, [storageKey]);
	return named === true;
}

const drawing = new Set<Promise<void>>();

/** Not awaited by the person who accepted. What fails here, `records:draw` tries again. */
export function drawRecordSoon(db: Db, acceptanceId: string, locale: string): void {
	const run = async () => {
		try {
			await drawRecord(db, getStorage(), acceptanceId, locale);
		} catch (cause) {
			logUndrawn([acceptanceId], cause);
		}
	};
	const running = run().finally(() => drawing.delete(running));
	drawing.add(running);
	onShutdown('acceptance records', async () => {
		await Promise.all(drawing);
	});
}

/** In random order: where the time does not suffice for all, the ones that fail hold up no other. */
export async function drawUndrawnRecords(
	db: Db,
	storage: StorageAdapter,
	which: 'recent' | 'overdue'
): Promise<void> {
	const rows = await db
		.select({ id: ndaAcceptance.id })
		.from(ndaAcceptance)
		.innerJoin(requester, eq(requester.id, ndaAcceptance.requesterId))
		.where(
			which === 'overdue'
				? overdue
				: and(
						undrawn,
						lt(ndaAcceptance.acceptedAt, ago(FIRST_RETRY_S)),
						gte(ndaAcceptance.acceptedAt, ago(OVERDUE_S))
					)
		)
		.orderBy(sql`random()`);

	const until = Date.now() + TICK_MS;
	const failed: string[] = [];
	let lastCause: unknown;
	for (const { id } of rows) {
		if (Date.now() >= until) break;
		try {
			await drawRecord(db, storage, id);
		} catch (cause) {
			failed.push(id);
			lastCause = cause;
		}
	}
	if (failed.length > 0) logUndrawn(failed, lastCause);
}

/** One line per run, however many failed. */
function logUndrawn(acceptanceIds: string[], cause: unknown): void {
	console.error(
		JSON.stringify({
			level: 'error',
			scope: 'acceptance-records',
			failed: acceptanceIds.length,
			acceptanceIds: acceptanceIds.slice(0, NAMED_IN_LOG),
			...faultFields(cause)
		})
	);
}

export async function countOverdueRecords(db: Db): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(ndaAcceptance)
		.innerJoin(requester, eq(requester.id, ndaAcceptance.requesterId))
		.where(overdue);
	return row!.count;
}

export interface OverdueRecord {
	id: string;
	email: string;
	agreement: string;
	version: number;
	acceptedAt: Date;
}

export async function listOverdueRecords(db: Db, locale: string): Promise<OverdueRecord[]> {
	const rows = await db
		.select({
			id: ndaAcceptance.id,
			email: ndaAcceptance.email,
			templateId: ndaTemplateVersion.templateId,
			version: ndaTemplateVersion.version,
			acceptedAt: ndaAcceptance.acceptedAt
		})
		.from(ndaAcceptance)
		.innerJoin(requester, eq(requester.id, ndaAcceptance.requesterId))
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
		.where(overdue)
		.orderBy(asc(ndaAcceptance.acceptedAt), asc(ndaAcceptance.id))
		.limit(LIST_LIMIT);
	const titles = await agreementTitles(db, [...new Set(rows.map((row) => row.templateId))], locale);
	return rows.map(({ templateId, ...row }) => ({ ...row, agreement: titles.get(templateId)! }));
}

/** Those of `acceptanceIds` whose record is still to be drawn. */
export async function undrawnAmong(db: Db, acceptanceIds: readonly string[]): Promise<Set<string>> {
	if (acceptanceIds.length === 0) return new Set();
	const rows = await db
		.select({ id: ndaAcceptance.id })
		.from(ndaAcceptance)
		.innerJoin(requester, eq(requester.id, ndaAcceptance.requesterId))
		.where(and(undrawn, inArray(ndaAcceptance.id, [...acceptanceIds])));
	return new Set(rows.map((row) => row.id));
}
