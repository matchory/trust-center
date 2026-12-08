import { createServer, type Server } from 'node:net';

/**
 * A few lines of SMTP that refuse at one chosen step, so a test gets the error
 * nodemailer itself builds from a real server's reply rather than one shaped
 * by hand. The replies are the ordinary shapes of real refusals, the
 * recipient's address included, because that address is what must not travel
 * further.
 */
export interface SmtpRefusal {
	url: string;
	close: () => Promise<void>;
}

export async function refusingSmtpServer(refuse: {
	/** Advertise AUTH and answer it with this line. */
	auth?: string;
	/** Answer RCPT TO with this line. */
	rcpt?: string;
}): Promise<SmtpRefusal> {
	const server: Server = createServer((socket) => {
		socket.setEncoding('utf8');
		socket.write('220 refusal.test ESMTP\r\n');
		let buffer = '';
		socket.on('data', (chunk: string) => {
			buffer += chunk;
			let end: number;
			while ((end = buffer.indexOf('\r\n')) !== -1) {
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const verb = line.split(' ')[0]!.toUpperCase();
				if (verb === 'EHLO') {
					socket.write(
						refuse.auth ? '250-refusal.test\r\n250 AUTH PLAIN\r\n' : '250 refusal.test\r\n'
					);
				} else if (verb === 'AUTH') {
					socket.write(`${refuse.auth ?? '235 2.7.0 ok'}\r\n`);
				} else if (verb === 'MAIL') {
					socket.write('250 2.1.0 ok\r\n');
				} else if (verb === 'RCPT') {
					socket.write(`${refuse.rcpt ?? '250 2.1.5 ok'}\r\n`);
				} else if (verb === 'RSET') {
					socket.write('250 2.0.0 ok\r\n');
				} else if (verb === 'QUIT') {
					socket.end('221 2.0.0 bye\r\n');
				} else {
					socket.write('502 5.5.1 not implemented\r\n');
				}
			}
		});
		socket.on('error', () => {});
	});

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('no port');

	const credentials = refuse.auth ? 'user:secret@' : '';
	return {
		url: `smtp://${credentials}127.0.0.1:${address.port}`,
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}

/** A port nothing listens on: bound once, then released. */
export async function closedPort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('no port');
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return address.port;
}
