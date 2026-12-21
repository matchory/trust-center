import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { recordAcceptance } from './acceptance';
import { activateGrants } from './activation';
import { acceptanceScopeSetting } from './settings';
import type { EffectiveVersion } from './templates';
import type { Db } from '../db';

/**
 * A requester signs an agreement (§6.1): the acceptance, every grant it now
 * completes, and the event, in one transaction. One acceptance can complete
 * several grants — a prospect who asked twice before signing once — so the
 * activation is a set operation, not a call about the grant that sent them here.
 *
 * The signed record's PDF is rendered by the caller afterwards: it is storage
 * I/O, and holding the transaction open across a render would hold its locks
 * for the length of one.
 */
export async function acceptAgreement(
	db: Db,
	input: {
		requesterId: string;
		templateId: string;
		versionId: string;
		typedName: string;
		sha256: string;
		origin: Origin;
	}
): Promise<{ acceptanceId: string; created: boolean; effective: EffectiveVersion }> {
	return db.transaction(async (tx) => {
		const accepted = await recordAcceptance(tx, {
			requesterId: input.requesterId,
			versionId: input.versionId,
			typedName: input.typedName,
			sha256: input.sha256,
			ip: input.origin.ip ?? null,
			ua: input.origin.ua ?? null,
			locales: getConfig().locales
		});

		await activateGrants(tx, input.requesterId, { scope: await acceptanceScopeSetting.get(tx) });

		// The typed name and the address are the requester's own data, so neither
		// reaches `meta` — §10 keeps that to the identifiers a reader needs.
		await recordEvent(tx, {
			action: 'nda_acceptance.recorded',
			actor: { type: 'requester', id: input.requesterId },
			subjectType: 'nda_acceptance',
			subjectId: accepted.acceptanceId,
			...input.origin,
			meta: { templateId: input.templateId, versionId: input.versionId }
		});

		return accepted;
	});
}
