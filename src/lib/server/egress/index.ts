import { ActivityIdsUnfit, activityIdsFit } from '../audit/stream';
import { getConfig } from '../config';
import { recordEgressFanout, withSpan } from '../telemetry';
import { checkSigningKeyCanary } from './canary';
import { claimDeliveries, deliverClaimed, disableStaleEndpoints } from './deliver';
import { fanOut } from './fanout';
import type { ClaimedDelivery } from './deliver';
import type { Db } from '../db';

/** Handed to phase two of the same tick; `runJob`'s lock keeps ticks from overlapping. */
let claimed: ClaimedDelivery[] = [];

/** Opens its own transaction: `runJob` holds its lock on another connection. */
export async function runEgressClaim(db: Db): Promise<void> {
	claimed = [];
	const config = getConfig();
	if (!config.egress.enabled) return;

	// With a changed key every signature is wrong, and delivering would auto-disable every endpoint.
	if ((await checkSigningKeyCanary(db, config.egress.signingKey)) === 'mismatch') {
		console.error(
			JSON.stringify({
				level: 'error',
				job: 'egress:deliver',
				message: 'EVENT_SIGNING_KEY does not match the stored canary; egress is halted'
			})
		);
		return;
	}

	const fit = await activityIdsFit(db);
	// What is already queued still goes out.
	if (!fit) {
		console.error(
			JSON.stringify({
				level: 'error',
				job: 'egress:deliver',
				message: new ActivityIdsUnfit().message
			})
		);
	}

	claimed = await db.transaction(async (tx) => {
		if (fit) {
			await withSpan('event fanout', {}, async (span) => {
				const result = await fanOut(tx);
				span.setAttribute('egress.enqueued', result.enqueued);
				recordEgressFanout(result.enqueued);
			});
		}

		return claimDeliveries(tx);
	});
}

export async function runEgressDeliveries(db: Db): Promise<void> {
	// Cleared before the first await, or a later tick whose phase one returned early sends it again.
	const batch = claimed;
	claimed = [];
	const config = getConfig();

	if (batch.length > 0) {
		await deliverClaimed(db, batch, {
			baseUrl: config.baseUrl,
			locale: config.defaultLocale,
			signingKey: config.egress.signingKey,
			allow: config.egress.allow,
			enabled: config.egress.enabled
		});
	}

	if (config.egress.enabled) await disableStaleEndpoints(db);
}
