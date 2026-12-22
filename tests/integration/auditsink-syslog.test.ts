import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createSyslogAdapter } from '../../src/lib/server/auditsink/syslog';
import { buildManifest, serializeBatch } from '../../src/lib/server/auditsink/serialize';
import { selfSigned, startSyslogServer, type SyslogServer } from '../helpers/syslog-server';
import type { SinkBatch } from '../../src/lib/server/auditsink/port';
import type { AuditRowText } from '../../src/lib/server/auditsink/serialize';

const server = selfSigned('localhost');
const client = selfSigned('trustcenter');
let running: SyslogServer | undefined;

afterEach(async () => {
	await running?.close();
	running = undefined;
});

function row(overrides: Partial<AuditRowText> = {}): AuditRowText {
	return {
		id: randomUUID(),
		seq: '42',
		at: '2026-09-04T12:00:00.123456Z',
		actor_type: 'staff',
		actor_id: 'staff-1',
		action: 'document.published',
		subject_type: 'document',
		subject_id: 'doc-1',
		ip: null,
		ua: null,
		request_id: 'req-1',
		meta: '{"a": 1}',
		actor_grant_id: null,
		actor_credential_id: null,
		actor_client_host: null,
		...overrides
	};
}

function batch(rows: readonly AuditRowText[] = [row(), row()]): SinkBatch {
	const id = randomUUID();
	const { body, digest } = serializeBatch(rows);

	return {
		id,
		body,
		digest,
		manifest: buildManifest({
			id,
			createdAt: '2026-09-04T12:00:00.000000Z',
			prevCursor: { xmin: 1n, seq: 1n },
			cursor: { xmin: 2n, seq: 42n },
			rowCount: rows.length,
			minSeq: 42n,
			maxSeq: 42n,
			byteCount: body.byteLength,
			digest
		})
	};
}

// Too large for the socket buffers, so the receiver goes away mid-write. After our FIN there is no
// signal left to observe, and a small batch would test the scheduler.
function inFlight(): AuditRowText[] {
	return Array.from({ length: 20_000 }, () => row());
}

function adapterFor(port: number, overrides: Record<string, unknown> = {}) {
	return createSyslogAdapter({
		host: '127.0.0.1',
		port,
		tls: true,
		ca: server.cert,
		facility: 'local0',
		maxMessageBytes: 8192,
		hostname: 'trust.example.com',
		...overrides
	});
}

describe('the syslog adapter', () => {
	it('sends one message per row and a trailing manifest message', async () => {
		running = await startSyslogServer({ tls: server });

		const sink = batch();
		await expect(adapterFor(running.port).ship(sink)).resolves.toBeNull();

		expect(running.messages).toHaveLength(3);
		expect(running.messages[0]).toContain(` ${sink.id} audit - `);
		expect(running.messages[2]).toContain(` ${sink.id} manifest - `);
		expect(running.messages[2]).toContain(sink.digest);
	});

	it('returns null rather than a key, because there is no object to point at', async () => {
		running = await startSyslogServer({ tls: server });

		await expect(adapterFor(running.port).ship(batch())).resolves.toBeNull();
	});

	it('refuses a server it cannot verify, and never disables rejectUnauthorized', async () => {
		running = await startSyslogServer({ tls: selfSigned('someone-else') });

		await expect(adapterFor(running.port).ship(batch())).rejects.toMatchObject({ reason: 'tls' });
	});

	it('presents a client certificate when one is configured', async () => {
		running = await startSyslogServer({ tls: server, requireClientCert: client });

		await expect(
			adapterFor(running.port, { clientCert: client.cert, clientKey: client.key }).ship(batch())
		).resolves.toBeNull();
	});

	it('fails when the receiver demands a client certificate and none is configured', async () => {
		running = await startSyslogServer({ tls: server, requireClientCert: client });

		await expect(adapterFor(running.port).ship(batch())).rejects.toMatchObject({ reason: 'tls' });
	});

	it('reports network when the receiver resets mid-batch', async () => {
		running = await startSyslogServer({ tls: server });
		running.closeAfter(1);

		await expect(adapterFor(running.port).ship(batch(inFlight()))).rejects.toMatchObject({
			reason: 'network'
		});
	});

	it('reports network when the receiver closes gracefully mid-batch', async () => {
		// A FIN, no reset and no error event: resolving on close alone would record a false delivery.
		running = await startSyslogServer({ tls: server });
		running.endAfter(1);

		await expect(adapterFor(running.port).ship(batch(inFlight()))).rejects.toMatchObject({
			reason: 'network'
		});
	});

	it('reports network when the receiver resets after taking the whole batch', async () => {
		// A reset after our FIN is `network`, not delivered: the receiver may have rejected the batch.
		running = await startSyslogServer({ tls: server });
		running.resetOnClientEnd();

		const sink = batch();
		await expect(adapterFor(running.port).ship(sink)).rejects.toMatchObject({
			reason: 'network'
		});
		// Every message was parsed before the reset, unlike the mid-batch case.
		expect(running.messages).toHaveLength(3);
		expect(running.messages[2]).toContain(` ${sink.id} manifest - `);
	});

	it('reports tls when the receiver drops the connection before the handshake', async () => {
		// A bare reset carries no TLS code; only the phase shows it was the handshake.
		running = await startSyslogServer();
		running.closeAfter(0);

		await expect(adapterFor(running.port).ship(batch())).rejects.toMatchObject({ reason: 'tls' });
	});

	it('reports network when nothing is listening', async () => {
		await expect(adapterFor(1).ship(batch())).rejects.toMatchObject({ reason: 'network' });
	});

	it('fails the batch with config when a row exceeds the message cap', async () => {
		running = await startSyslogServer({ tls: server });

		await expect(
			adapterFor(running.port, { maxMessageBytes: 64 }).ship(batch())
		).rejects.toMatchObject({ reason: 'config' });
		expect(running.messages).toHaveLength(0);
		expect(running.connections()).toBe(0);
	});

	it('opens no connection at all when a later row is the oversized one', async () => {
		running = await startSyslogServer({ tls: server });
		const rows = [row(), row({ meta: `{"pad":"${'x'.repeat(400)}"}` })];

		// Above the first row's 379 bytes and below the padded one's 779, so the later row is what fails.
		await expect(
			adapterFor(running.port, { maxMessageBytes: 500 }).ship(batch(rows))
		).rejects.toMatchObject({ reason: 'config' });
		// A batch written and then discarded would leave no messages either.
		expect(running.connections()).toBe(0);
	});

	it('speaks plain TCP when the scheme says so', async () => {
		running = await startSyslogServer();

		await expect(
			adapterFor(running.port, { tls: false, ca: undefined }).ship(batch())
		).resolves.toBeNull();
	});

	it('writes an attestation as one message', async () => {
		running = await startSyslogServer({ tls: server });

		await adapterFor(running.port).attest({
			at: '2026-09-04T12:00:00.000Z',
			event_count: '10',
			max_seq: '10',
			cursor: { xmin: '5', seq: '10' },
			last_batch_id: null,
			batches_since: 2
		});

		expect(running.messages).toHaveLength(1);
		expect(running.messages[0]).toContain(' attest - ');
	});
});
