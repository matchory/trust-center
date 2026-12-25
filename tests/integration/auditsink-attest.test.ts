import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { lastAttestedAt } from '../../src/lib/server/auditsink/attest';
import { createDb, type Db } from '../../src/lib/server/db';
import { alwaysSucceeds } from '../helpers/auditsink';
import type { AuditSinkAdapter, Attestation } from '../../src/lib/server/auditsink/port';

let adapters: AuditSinkAdapter[] = [];

vi.mock('../../src/lib/server/auditsink/adapters', () => ({ activeAdapters: () => adapters }));
vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		auditSink: {
			enabled: true,
			batchRows: 1000,
			maxAgeMs: 60 * 60_000,
			maxBytes: 8e6,
			attestIntervalMs: 60 * 60_000
		}
	})
}));

const { runAuditSinkBatch, runAuditSinkShip } = await import('../../src/lib/server/auditsink');

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

const forget = () => db.execute(sql`DELETE FROM setting WHERE key LIKE 'auditsink.attested_at.%'`);

beforeEach(async () => {
	await forget();
});

afterAll(async () => {
	await forget();
	await close();
});

function sink(name: 's3' | 'syslog', reachable: () => boolean) {
	const received: Attestation[] = [];
	const adapter: AuditSinkAdapter = {
		...alwaysSucceeds(name),
		async attest(attestation) {
			if (!reachable()) throw new Error('unreachable');
			received.push(attestation);
		}
	};
	return { adapter, received };
}

async function tick(): Promise<void> {
	await runAuditSinkBatch(db);
	await runAuditSinkShip(db);
}

it('marks an attestation only for the sink that took it, and tries the other again on the next tick', async () => {
	let up = false;
	const s3 = sink('s3', () => up);
	const syslog = sink('syslog', () => true);
	adapters = [s3.adapter, syslog.adapter];

	await tick();
	expect(await lastAttestedAt(db, 's3')).toBeNull();
	expect(await lastAttestedAt(db, 'syslog')).toEqual(new Date(syslog.received[0]!.at));

	up = true;
	await tick();
	expect(await lastAttestedAt(db, 's3')).toEqual(new Date(s3.received[0]!.at));
	expect(syslog.received).toHaveLength(1);
});

it('marks nothing when no sink can be reached', async () => {
	adapters = [sink('s3', () => false).adapter, sink('syslog', () => false).adapter];

	await tick();

	expect(await lastAttestedAt(db, 's3')).toBeNull();
	expect(await lastAttestedAt(db, 'syslog')).toBeNull();
});
