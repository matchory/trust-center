import { getConfig } from '../config';
import { ActivityIdsUnfit, assertActivityIdsFit } from '../audit/stream';
import { withSpan } from '../telemetry';
import { activeAdapters } from './adapters';
import { attestationDue, buildAttestation, markAttested } from './attest';
import { buildBatch } from './reader';
import { claimShipments, shipClaimed } from './ship';
import type { Attestation, SinkBatch } from './port';
import type { ClaimedShipment } from './ship';
import type { SinkName } from '../db/schema';
import type { Db } from '../db';

const CLAIM_LIMIT = 25;

/** Handed to phase two of the same tick; `runJob`'s lock keeps ticks from overlapping. */
let claimed: ClaimedShipment[] = [];
let prebuilt = new Map<string, SinkBatch>();
let pendingAttestations = new Map<SinkName, Attestation>();

function reset(): void {
	claimed = [];
	prebuilt = new Map();
	pendingAttestations = new Map();
}

export async function runAuditSinkBatch(db: Db): Promise<void> {
	reset();

	const { auditSink } = getConfig();
	if (!auditSink.enabled) return;

	const sinks = activeAdapters().map((adapter): SinkName => adapter.name);
	if (sinks.length === 0) return;

	try {
		await assertActivityIdsFit(db);
		const batch = await buildBatch(db, {
			batchRows: auditSink.batchRows,
			maxAgeMs: auditSink.maxAgeMs,
			maxBytes: auditSink.maxBytes
		});
		if (batch) prebuilt.set(batch.id, batch);
	} catch (cause) {
		// Batches already cut still ship: their ranges name stored ids, which never change.
		if (!(cause instanceof ActivityIdsUnfit)) throw cause;
		console.error(
			JSON.stringify({ level: 'error', job: 'auditsink:batch', message: cause.message })
		);
	}

	claimed = await claimShipments(db, sinks, CLAIM_LIMIT);

	// Only built here: this runs inside the advisory lock, which must not be held across the network.
	for (const sink of sinks) {
		if (await attestationDue(db, sink, auditSink.attestIntervalMs)) {
			pendingAttestations.set(sink, await buildAttestation(db, sink));
		}
	}
}

export async function runAuditSinkShip(db: Db): Promise<void> {
	const active = activeAdapters();
	if (active.length === 0) return reset();

	if (claimed.length > 0) {
		await withSpan('audit sink ship', { 'auditsink.batches': claimed.length }, () =>
			shipClaimed(db, claimed, active, prebuilt)
		);
	}

	await Promise.all(
		active.map(async (adapter) => {
			const attestation = pendingAttestations.get(adapter.name);
			if (!attestation) return;

			// Unmarked it stays due, so the next tick tries again and the console shows the last one
			// that arrived.
			const arrived = await adapter.attest(attestation).then(
				() => true,
				() => false
			);
			if (arrived) await markAttested(db, adapter.name, new Date(attestation.at));
		})
	);

	reset();
}
