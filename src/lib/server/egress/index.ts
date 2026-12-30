import { ActivityIdsUnfit, activityIdsFit } from '../audit/stream';
import { getConfig } from '../config';
import { recordEgressFanout, withSpan } from '../telemetry';
import { checkSigningKeyCanary } from './canary';
import { claimDeliveries, deliverClaimed } from './deliver';
import { fanOut } from './fanout';
import { claimMessages, redrawMessages, type ClaimedMessage } from './messages';
import type { ClaimedDelivery } from './deliver';
import type { Db } from '../db';

/** Handed to phase two of the same tick, which runs without `runJob`'s lock. */
let claimed: { deliveries: ClaimedDelivery[]; messages: ClaimedMessage[] } | null = null;

/** Opens its own transaction: `runJob` holds its lock on another connection. */
export async function runEgressClaim(db: Db): Promise<void> {
	claimed = null;
	const config = getConfig();
	if (!config.egress.enabled) return;

	// With a changed key every signature is wrong, and delivering would auto-disable every endpoint.
	if ((await checkSigningKeyCanary(db, config.egress.signingKey)) === 'mismatch') {
		throw new Error('EVENT_SIGNING_KEY does not match the stored canary; egress is halted');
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

		return {
			deliveries: await claimDeliveries(tx),
			messages: await claimMessages(tx, config.egress.channels)
		};
	});
}

export async function runEgressDeliveries(db: Db): Promise<void> {
	// Cleared before the first await, or a later tick whose phase one returned early sends it again.
	const batch = claimed;
	claimed = null;
	if (!batch) return;

	const { egress, baseUrl, defaultLocale: locale } = getConfig();
	const options = { ...egress, baseUrl, locale };
	await Promise.all([
		deliverClaimed(db, batch.deliveries, options),
		redrawMessages(db, batch.messages, options)
	]);
}
