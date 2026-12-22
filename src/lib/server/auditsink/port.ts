import type { BatchManifest } from './serialize';
import type { ShipmentErrorReason, SinkName } from '../db/schema';

export interface SinkBatch {
	id: string;
	body: Uint8Array<ArrayBuffer>;
	digest: string;
	manifest: BatchManifest;
}

/** `none`: what we write is not retained. `unknown`: we may not read the bucket's lock setting. */
export type ObjectLockStatus = 'compliance' | 'governance' | 'none' | 'unknown';

export interface Attestation {
	at: string;
	event_count: string;
	max_seq: string;
	cursor: { xmin: string; seq: string };
	last_batch_id: string | null;
	batches_since: number;
}

export interface AuditSinkAdapter {
	readonly name: SinkName;
	ship(batch: SinkBatch): Promise<string | null>;
	attest(attestation: Attestation): Promise<void>;
	objectLock?(): Promise<ObjectLockStatus>;
}

/** A closed-set reason, never a provider's message: it is stored where nothing is deleted. */
export class SinkError extends Error {
	constructor(
		readonly reason: ShipmentErrorReason,
		readonly statusCode?: number
	) {
		super(reason);
		this.name = 'SinkError';
	}
}
