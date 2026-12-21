import { and, eq } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { ndaAcceptance, ndaTemplateTranslation, ndaTemplateVersion } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import { getStorage } from '../storage';
import { recordAcceptance } from './acceptance';
import { activateGrants } from './activation';
import { renderRecord, storeRecord } from './record';
import { acceptanceScopeSetting } from './settings';
import type { Db } from '../db';

/**
 * The submitted version is not a version of the agreement the page is about. The
 * route checks that the person owes the agreement in the URL, so a version of
 * another one would be signed on the strength of a debt it does not answer.
 */
export class VersionNotOfAgreement extends Error {}

/**
 * A requester signs an agreement (§6.1): the acceptance, every grant it now
 * completes, the signed record, its mail to both parties, and the event, in one
 * transaction. One acceptance can complete several grants — a prospect who
 * asked twice before signing once — so the activation is a set operation, not
 * a call about the grant that sent them here.
 *
 * The record is rendered and stored inside the transaction, so the acceptance,
 * its evidence and the mail carrying it commit together (§12 deviation 12: no
 * window in which the acceptance exists with no evidence behind it). The cost
 * is a transaction held across a render and a storage write; what it holds is
 * this requester's new acceptance and grants, which nobody else is writing. A
 * rollback after the put leaves an unreferenced object, which the storage
 * sweep removes.
 *
 * A re-submit is the same acceptance: it renders, mails and records nothing —
 * a second render would orphan the first object and restamp the record's date.
 */
export async function acceptAgreement(
	db: Db,
	input: {
		requesterId: string;
		templateId: string;
		versionId: string;
		typedName: string;
		sha256: string;
		/** The signatory's locale: the record and their copy are written in it. */
		locale: string;
		origin: Origin;
	}
): Promise<{ acceptanceId: string; created: boolean }> {
	const config = getConfig();

	return db.transaction(async (tx) => {
		const [version] = await tx
			.select({ templateId: ndaTemplateVersion.templateId })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, input.versionId))
			.limit(1);
		if (version && version.templateId !== input.templateId) {
			throw new VersionNotOfAgreement('the version belongs to another agreement');
		}

		const { acceptanceId, created, effective } = await recordAcceptance(tx, {
			requesterId: input.requesterId,
			versionId: input.versionId,
			typedName: input.typedName,
			sha256: input.sha256,
			ip: input.origin.ip ?? null,
			ua: input.origin.ua ?? null,
			locales: config.locales
		});

		await activateGrants(tx, input.requesterId, { scope: await acceptanceScopeSetting.get(tx) });

		if (!created) return { acceptanceId, created };

		// Every enabled locale has a body (that is what makes a version
		// effective), so this misses only a locale the operator has disabled.
		const body = effective.bodies[input.locale];
		if (body) {
			// The row's own date, identity and address, so the record says what the
			// acceptance row says.
			const [signed] = await tx
				.select({
					acceptedAt: ndaAcceptance.acceptedAt,
					email: ndaAcceptance.email,
					company: ndaAcceptance.company,
					ip: ndaAcceptance.ip
				})
				.from(ndaAcceptance)
				.where(eq(ndaAcceptance.id, acceptanceId));
			const [name] = await tx
				.select({ name: ndaTemplateTranslation.name })
				.from(ndaTemplateTranslation)
				.where(
					and(
						eq(ndaTemplateTranslation.templateId, input.templateId),
						eq(ndaTemplateTranslation.locale, input.locale)
					)
				)
				.limit(1);
			const agreement = name?.name ?? input.templateId;

			const storageKey = await storeRecord(
				tx,
				getStorage(),
				acceptanceId,
				await renderRecord({
					fontDir: config.ndaFontDir,
					title: agreement,
					version: effective.version,
					bodyMd: body.bodyMd,
					typedName: input.typedName,
					email: signed!.email,
					company: signed!.company,
					acceptedAt: signed!.acceptedAt,
					ip: signed!.ip,
					sha256: body.sha256,
					locale: input.locale
				})
			);

			// §9.5: an unset STAFF_NOTIFICATION_EMAIL is a valid deployment. "Both
			// parties get a copy" then degrades to one, and the operator's copy is
			// the stored object and the admin view — the record never depends on
			// mail having been configured. Each copy renders in its own reader's
			// locale, which is why the operator's is not simply a second address.
			const copies = [{ to: signed!.email, locale: input.locale }];
			if (config.mail.staffNotificationEmail) {
				copies.push({ to: config.mail.staffNotificationEmail, locale: config.defaultLocale });
			}
			const attachments = [
				{ filename: 'acceptance.pdf', contentType: 'application/pdf', storageKey }
			];
			for (const copy of copies) {
				await enqueueEmail(tx, {
					...copy,
					template: 'nda_record',
					payload: { agreement, attachments }
				});
			}
		}

		// The typed name and the address are the requester's own data, so neither
		// reaches `meta` — §10 keeps that to the identifiers a reader needs.
		await recordEvent(tx, {
			action: 'nda_acceptance.recorded',
			actor: { type: 'requester', id: input.requesterId },
			subjectType: 'nda_acceptance',
			subjectId: acceptanceId,
			...input.origin,
			meta: { templateId: input.templateId, versionId: input.versionId }
		});

		return { acceptanceId, created };
	});
}
