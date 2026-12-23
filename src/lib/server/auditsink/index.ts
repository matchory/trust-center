import { getConfig } from '../config';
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
let pendingAttestation: Attestation | null = null;

function reset(): void {
	claimed = [];
	prebuilt = new Map();
	pendingAttestation = null;
}

export async function runAuditSinkBatch(db: Db): Promise<void> {
	reset();

	const { auditSink } = getConfig();
	if (!auditSink.enabled) return;

	const sinks = activeAdapters().map((adapter): SinkName => adapter.name);
	if (sinks.length === 0) return;

	const batch = await buildBatch(db, {
		batchRows: auditSink.batchRows,
		maxAgeMs: auditSink.maxAgeMs,
		maxBytes: auditSink.maxBytes
	});
	if (batch) prebuilt.set(batch.id, batch);

	claimed = await claimShipments(db, sinks, CLAIM_LIMIT);

	// Only built here: this runs inside the advisory lock, which must not be held across the network.
	if (await attestationDue(db, auditSink.attestIntervalMs)) {
		pendingAttestation = await buildAttestation(db);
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

	if (pendingAttestation) {
		const attestation = pendingAttestation;

		// Swallowed per sink, so one dead sink neither blocks the others nor builds up a backlog.
		await Promise.all(active.map((adapter) => adapter.attest(attestation).catch(() => undefined)));
		await markAttested(db, new Date(attestation.at));
	}

	reset();
}
