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

let opensslChecked = false;

/** `openssl version` is not enough: builds before 1.1.1 lack `req -addext`. */
function requireOpenssl(): void {
	if (opensslChecked) return;

	// `req -help` writes to stderr, and some builds exit non-zero.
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
	messages: string[];
	/** Counted before any handshake, so zero proves that no socket was opened. */
	connections: () => number;
	/** Zero closes on the first byte, which for a TLS client is its ClientHello. */
	closeAfter: (frames: number) => void;
	/** A FIN and no reset: the client sees no error. */
	endAfter: (frames: number) => void;
	resetOnClientEnd: () => void;
	close: () => Promise<void>;
}

export async function startSyslogServer(
	options: {
		tls?: Material;
		requireClientCert?: Material;
	} = {}
): Promise<SyslogServer> {
	const messages: string[] = [];
	const open = new Set<{ destroy: () => void }>();
	let accepted = 0;
	let closeAtFrame = Infinity;
	let endAtFrame = Infinity;
	let resetWhenClientEnds = false;
	// A TLSSocket's own `resetAndDestroy` throws ERR_INVALID_HANDLE_TYPE, so the raw socket is
	// kept. Only the latest: the adapter opens one connection per batch.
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
		// The client's FIN means every byte has arrived, so this reset is always after the write.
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
		// `close()` waits for every connection, and one a failed batch abandoned never ends.
		close: () =>
			new Promise((resolve) => {
				for (const socket of open) socket.destroy();
				server.close(() => resolve());
			})
	};
}
