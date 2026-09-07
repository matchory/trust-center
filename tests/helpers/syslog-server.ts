import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from 'node:net';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';

export interface Material {
	cert: string;
	key: string;
}

const INSTALL_HINT =
	"The syslog sink's TLS tests generate a certificate valid for one day, because a " +
	'checked-in fixture would expire and fail the suite on a date nobody touched the code. ' +
	'Install OpenSSL 1.1.1 or newer — `openssl req` must support `-addext` — and re-run. ' +
	'See README.md, "Developing".';

/** Checked once per worker: the probe costs a process spawn, and `selfSigned`
 * is called at module scope by every file that needs TLS material. */
let opensslChecked = false;

/**
 * `openssl` is a prerequisite of this file — not of the application, which
 * shells out to nothing. Declared here because `execFileSync` reports a
 * missing binary as a bare ENOENT spawn error attributed to whichever test
 * touched it first, which reads as a broken syslog adapter rather than as a
 * missing tool, and because a build old enough to lack `req -addext` (before
 * 1.1.1) still answers `openssl version` perfectly happily.
 */
function requireOpenssl(): void {
	if (opensslChecked) return;

	// spawnSync rather than execFileSync: `req -help` writes its flag list to
	// *stderr*, and some builds exit non-zero for a help request, so neither
	// the status nor stdout alone answers the question.
	const probe = spawnSync('openssl', ['req', '-help'], { encoding: 'utf8' });

	if (probe.error) {
		throw new Error(`openssl is required by the integration suite. ${INSTALL_HINT}`);
	}
	if (!`${probe.stdout ?? ''}${probe.stderr ?? ''}`.includes('-addext')) {
		throw new Error(
			`the installed openssl does not support \`req -addext\`, which is how the ` +
				`certificate gets the subjectAltName Node's verifier requires. ${INSTALL_HINT}`
		);
	}

	opensslChecked = true;
}

/** A self-signed certificate that is also its own CA, so a test can pass it as
 * `ca` and exercise private-CA verification without a signing chain. */
export function selfSigned(commonName: string): Material {
	requireOpenssl();

	const dir = mkdtempSync(join(tmpdir(), 'syslog-tls-'));
	const keyPath = join(dir, 'key.pem');
	const certPath = join(dir, 'cert.pem');

	execFileSync('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-keyout',
		keyPath,
		'-out',
		certPath,
		'-days',
		'1',
		'-subj',
		`/CN=${commonName}`,
		'-addext',
		'subjectAltName=DNS:localhost,IP:127.0.0.1'
	]);

	return { cert: readFileSync(certPath, 'utf8'), key: readFileSync(keyPath, 'utf8') };
}

export interface SyslogServer {
	port: number;
	/** Complete RFC 6587 frames, unframed back into messages. */
	messages: string[];
	/** TCP connections accepted, counted before any handshake. An adapter that
	 * rejects a batch without opening a socket is the only way this stays zero,
	 * and unlike `messages` it cannot be zero merely because a discarded write
	 * never reached the wire. */
	connections: () => number;
	/** Destroys the socket mid-stream once n complete frames have arrived, for
	 * the write-failure test. Zero closes on the first byte, which for a TLS
	 * client is its ClientHello — a receiver that refuses to negotiate. */
	closeAfter: (frames: number) => void;
	/** Closes the socket *gracefully* once n complete frames have arrived: a FIN
	 * and no reset, which is how a receiver that hits a parse error gives up.
	 * The client sees no error at all, so this is the shape a sink can most
	 * easily record as delivered when it was not. */
	endAfter: (frames: number) => void;
	/** Resets the connection when the *client* half-closes, so the whole batch
	 * has been taken and parsed first: a receiver ending the batch with
	 * `SO_LINGER 0` or an abrupt `destroy()` instead of a clean `end()`, which
	 * is §13's reset-*after*-the-write case. `closeAfter` is the reset during
	 * it, and the two must map to the same reason for different reasons. */
	resetOnClientEnd: () => void;
	close: () => Promise<void>;
}

/**
 * A receiver on loopback that un-frames RFC 6587 octet counting, so the tests
 * assert what a real syslog server would parse rather than what the adapter
 * believes it wrote.
 */
export async function startSyslogServer(
	options: {
		tls?: Material;
		/** Set to require a client certificate, for the mutual-TLS test. */
		requireClientCert?: Material;
	} = {}
): Promise<SyslogServer> {
	const messages: string[] = [];
	const open = new Set<{ destroy: () => void }>();
	let accepted = 0;
	let closeAtFrame = Infinity;
	let endAtFrame = Infinity;
	let resetWhenClientEnds = false;
	// The raw TCP socket, captured before any handshake. A TLSSocket's own
	// `resetAndDestroy` throws ERR_INVALID_HANDLE_TYPE — an RST is a property of
	// the transport, not of the TLS session — and the server's own `connection`
	// event is the documented public way to hold the transport for both server
	// kinds. Only the most recent one is kept, which is sound because the
	// adapter opens one connection per batch and closes it: a test that ships
	// two batches concurrently would have to pair them properly.
	let transport: Socket | undefined;

	const onConnection = (socket: NodeJS.ReadWriteStream & { destroy: () => void }) => {
		const raw = transport;
		let buffer = Buffer.alloc(0);
		open.add(socket);

		socket.on('data', (chunk: Buffer) => {
			if (messages.length >= closeAtFrame) return socket.destroy();
			if (messages.length >= endAtFrame) return void socket.end();
			buffer = Buffer.concat([buffer, chunk]);

			for (;;) {
				const space = buffer.indexOf(0x20);
				if (space < 0) return;

				const length = Number(buffer.subarray(0, space).toString('ascii'));
				if (!Number.isFinite(length)) return;
				if (buffer.byteLength < space + 1 + length) return;

				messages.push(buffer.subarray(space + 1, space + 1 + length).toString('utf8'));
				buffer = buffer.subarray(space + 1 + length);

				if (messages.length >= closeAtFrame) {
					socket.destroy();
					return;
				}
				if (messages.length >= endAtFrame) {
					socket.end();
					return;
				}
			}
		});
		socket.on('close', () => open.delete(socket));
		socket.on('error', () => undefined);
		// The client's FIN is the point at which every byte of the batch has
		// arrived, so resetting here is unambiguously "after the write" — no
		// dependence on socket buffer sizes or on scheduling.
		socket.on('end', () => (resetWhenClientEnds ? raw?.resetAndDestroy() : undefined));
	};

	const server: TlsServer | TcpServer = options.tls
		? createTlsServer(
				{
					cert: options.tls.cert,
					key: options.tls.key,
					requestCert: options.requireClientCert !== undefined,
					rejectUnauthorized: options.requireClientCert !== undefined,
					ca: options.requireClientCert ? [options.requireClientCert.cert] : undefined
				},
				onConnection
			)
		: createTcpServer(onConnection);

	// On the raw server rather than in the connection handler, so a TLS
	// connection counts even when its handshake never completes.
	server.on('connection', (socket: Socket) => {
		accepted += 1;
		transport = socket;
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('no port');

	return {
		port: address.port,
		messages,
		connections: () => accepted,
		closeAfter: (frames) => (closeAtFrame = frames),
		endAfter: (frames) => (endAtFrame = frames),
		resetOnClientEnd: () => (resetWhenClientEnds = true),
		// Sockets are destroyed rather than waited on: `close()` fires its
		// callback only once every connection has ended, so a socket the adapter
		// abandoned on a failed batch would hang the suite's afterEach.
		close: () =>
			new Promise((resolve) => {
				for (const socket of open) socket.destroy();
				server.close(() => resolve());
			})
	};
}
