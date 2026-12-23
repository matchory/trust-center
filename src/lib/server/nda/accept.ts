import { eq } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { ndaAcceptance, ndaTemplateVersion } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import { getStorage } from '../storage';
import { recordAcceptance } from './acceptance';
import { activateGrants } from './activation';
import { agreementTitles, recordFilename } from './names';
import { renderRecord, storeRecord } from './record';
import { acceptanceScopeSetting } from './settings';
import type { Db } from '../db';

/** Signing it would rest on a debt for another agreement: the one in the URL. */
export class VersionNotOfAgreement extends Error {}

export async function acceptAgreement(
	db: Db,
	input: {
		requesterId: string;
		templateId: string;
		versionId: string;
		typedName: string;
		sha256: string;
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

		// Only when created: a second render would orphan the first object and restamp its date.
		if (created) {
			const body = effective.bodies[input.locale];
			if (body) {
				const [signed] = await tx
					.select({
						acceptedAt: ndaAcceptance.acceptedAt,
						email: ndaAcceptance.email,
						company: ndaAcceptance.company,
						ip: ndaAcceptance.ip
					})
					.from(ndaAcceptance)
					.where(eq(ndaAcceptance.id, acceptanceId));
				const agreement = (await agreementTitles(tx, [input.templateId], input.locale)).get(
					input.templateId
				)!;

				// A rollback from here on leaves an unreferenced object, which the storage sweep removes.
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

				const attachments = [
					{
						filename: recordFilename(agreement, effective.version, input.locale),
						contentType: 'application/pdf',
						storageKey
					}
				];
				const copies = [{ to: signed!.email, locale: input.locale }];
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
			}

			// Before the activation it causes, so the log reads in that order. The typed name and
			// address are personal data and stay out of `meta`.
			await recordEvent(tx, {
				action: 'nda_acceptance.recorded',
				actor: { type: 'requester', id: input.requesterId },
				subjectType: 'nda_acceptance',
				subjectId: acceptanceId,
				...input.origin,
				meta: { templateId: input.templateId, versionId: input.versionId }
			});
		}

		await activateGrants(tx, input.requesterId, {
			scope: await acceptanceScopeSetting.get(tx),
			locales: config.locales
		});

		return { acceptanceId, created };
	});
}
