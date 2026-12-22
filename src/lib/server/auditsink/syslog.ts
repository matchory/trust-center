import { connect as connectTcp, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { SinkError } from './port';
import { canonicalLines } from './serialize';
import { buildMessage, frame, MessageTooLarge } from './syslog-message';
import type { Attestation, AuditSinkAdapter, SinkBatch } from './port';

/** A socket idle timer, reset by every write, not a deadline for the batch. */
const TIMEOUT_MS = 30_000;

export interface SyslogSinkConfig {
	host: string;
	port: number;
	tls: boolean;
	ca?: string;
	clientCert?: string;
	clientKey?: string;
	facility: string;
	maxMessageBytes: number;
	hostname: string;
}

export function socketReason(cause: unknown): SinkError {
	const code = (cause as { code?: string } | null)?.code ?? '';
	const name = cause instanceof Error ? cause.name : '';

	// ERR_SSL_* is how Node reports a receiver that refuses our client certificate.
	if (
		code.startsWith('ERR_TLS') ||
		code.startsWith('ERR_SSL') ||
		code.startsWith('UNABLE_TO_') ||
		code.startsWith('CERT_') ||
		code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
		code === 'SELF_SIGNED_CERT_IN_CHAIN'
	) {
		return new SinkError('tls');
	}
	if (name === 'TimeoutError' || code === 'ETIMEDOUT') return new SinkError('timeout');

	return new SinkError('network');
}

export function createSyslogAdapter(config: SyslogSinkConfig): AuditSinkAdapter {
	/** A reset between TCP connect and handshake is a refused negotiation without a TLS code. */
	function phaseReason(cause: unknown, connected: boolean, secure: boolean): SinkError {
		const reason = socketReason(cause);

		return reason.reason === 'network' && config.tls && connected && !secure
			? new SinkError('tls')
			: reason;
	}

	/** One connection per batch: a half-written one could not be resynchronised. */
	async function send(procId: string, messages: readonly { msgId: string; body: string }[]) {
		const frames = messages.map((entry) => {
			const message = buildMessage({
				facility: config.facility,
				hostname: config.hostname,
				procId,
				msgId: entry.msgId,
				timestamp: new Date(),
				message: entry.body
			});
			const framed = frame(message);

			// Before the socket opens, so an oversized row cannot leave a partial batch behind.
			if (framed.byteLength > config.maxMessageBytes) {
				throw new MessageTooLarge(framed.byteLength);
			}

			return framed;
		});

		await new Promise<void>((resolve, reject) => {
			let connected = false;
			let secure = !config.tls;
			let ended = false;
			const socket: Socket = config.tls
				? connectTls({
						host: config.host,
						port: config.port,
						ca: config.ca ? [config.ca] : undefined,
						cert: config.clientCert,
						key: config.clientKey,
						// Never disabled, and deliberately not configurable.
						rejectUnauthorized: true
					})
				: connectTcp({ host: config.host, port: config.port });

			const fail = (cause: unknown) => {
				reject(phaseReason(cause, connected, secure));
				socket.destroy();
			};

			// `socketReason` reads the code; a plain Error would be reported as `network`.
			socket.setTimeout(TIMEOUT_MS, () =>
				fail(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
			);
			socket.on('error', fail);
			socket.on('connect', () => (connected = true));
			// Success is the peer closing after we finished writing. Under TLS 1.3 a refused client
			// certificate arrives only after the writes seem to succeed, and a receiver that gives up
			// mid-batch may send just a FIN.
			socket.on('end', () => (ended ? undefined : fail({ code: 'ECONNRESET' })));
			socket.on('close', () => (ended ? resolve() : fail({ code: 'ECONNRESET' })));
			socket.on(config.tls ? 'secureConnect' : 'connect', () => {
				secure = true;
				socket.write(Buffer.concat(frames), (error) => {
					if (error) return fail(error);
					ended = true;
					socket.end();
				});
			});
		});
	}

	function guard<T>(work: () => Promise<T>): Promise<T> {
		return work().catch((cause: unknown) => {
			if (cause instanceof MessageTooLarge) throw new SinkError('config');
			if (cause instanceof SinkError) throw cause;
			throw socketReason(cause);
		});
	}

	return {
		name: 'syslog',
		async ship(batch: SinkBatch): Promise<null> {
			const lines = canonicalLines(batch.body);

			await guard(() =>
				send(batch.id, [
					...lines.map((body) => ({ msgId: 'audit', body })),
					{ msgId: 'manifest', body: JSON.stringify(batch.manifest) }
				])
			);

			return null;
		},
		async attest(attestation: Attestation): Promise<void> {
			await guard(() =>
				send('attestation', [{ msgId: 'attest', body: JSON.stringify(attestation) }])
			);
		}
	};
}
