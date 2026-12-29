import { eq } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { ndaTemplateVersion } from '../db/schema';
import { recordAcceptance } from './acceptance';
import { activateGrants } from './activation';
import { acceptanceScopeSetting } from './settings';
import { drawRecordSoon } from './undrawn';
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

	const outcome = await db.transaction(async (tx) => {
		const [version] = await tx
			.select({ templateId: ndaTemplateVersion.templateId })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, input.versionId))
			.limit(1);
		if (version && version.templateId !== input.templateId) {
			throw new VersionNotOfAgreement('the version belongs to another agreement');
		}

		const { acceptanceId, created } = await recordAcceptance(tx, {
			requesterId: input.requesterId,
			versionId: input.versionId,
			typedName: input.typedName,
			sha256: input.sha256,
			ip: input.origin.ip ?? null,
			ua: input.origin.ua ?? null,
			locales: config.locales
		});

		if (created) {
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

	if (outcome.created) drawRecordSoon(db, outcome.acceptanceId, input.locale);
	return outcome;
}
