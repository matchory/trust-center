import { afterEach, describe, expect, it } from 'vitest';
import { mailErrorReason, MAIL_ERROR_PATTERN } from '../../src/lib/server/mail/errors';
import { createSmtpMailer } from '../../src/lib/server/mail/smtp';
import { StorageObjectNotFound } from '../../src/lib/server/storage';
import { closedPort, refusingSmtpServer, type SmtpRefusal } from '../helpers/smtp-refusal';

const RECIPIENT = 'alice@acme.example';

let server: SmtpRefusal | undefined;
afterEach(async () => {
	await server?.close();
	server = undefined;
});

/** The error nodemailer raises for this server, from a real send. */
async function sendError(url: string): Promise<unknown> {
	try {
		await createSmtpMailer(url).send({
			to: RECIPIENT,
			from: 'trust@test.invalid',
			subject: 'subject',
			text: 'body'
		});
	} catch (cause) {
		return cause;
	}
	throw new Error('expected the send to fail');
}

describe('mailErrorReason', () => {
	// The reason a bounce is the likeliest failure is also why this column
	// matters: the server's own sentence names the address (issue #11).
	it('reads a rejected recipient as a token and its codes, without the address', async () => {
		server = await refusingSmtpServer({
			rcpt: `550 5.1.1 <${RECIPIENT}>: Recipient address rejected: User unknown`
		});
		const cause = await sendError(server.url);

		expect(String((cause as Error).message)).toContain(RECIPIENT);
		expect(mailErrorReason(cause)).toBe('recipient_rejected (550 5.1.1)');
	});

	it('reads a refused login as auth_failed', async () => {
		server = await refusingSmtpServer({ auth: '535 5.7.8 Error: authentication failed' });

		expect(mailErrorReason(await sendError(server.url))).toBe('auth_failed (535 5.7.8)');
	});

	it('reads any other refusal as rejected, with its codes', async () => {
		server = await refusingSmtpServer({
			rcpt: `554 5.7.1 <${RECIPIENT}>: Relay access denied`
		});

		expect(mailErrorReason(await sendError(server.url))).toBe('rejected (554 5.7.1)');
	});

	it('reads a server that is not there as connection', async () => {
		const port = await closedPort();

		expect(mailErrorReason(await sendError(`smtp://127.0.0.1:${port}`))).toBe('connection');
	});

	it('reads an attachment a purge removed as attachment_missing', () => {
		expect(mailErrorReason(new StorageObjectNotFound('nda/abc'))).toBe('attachment_missing');
	});

	it('reads anything else as other, never as its message', () => {
		expect(mailErrorReason(new Error(`could not reach ${RECIPIENT}`))).toBe('other');
		expect(mailErrorReason(`thrown string naming ${RECIPIENT}`)).toBe('other');
	});

	it('takes only digits from a reply, even a malformed one', () => {
		const cause = Object.assign(new Error('x'), {
			code: 'EENVELOPE',
			responseCode: 550,
			response: `550 <${RECIPIENT}> 5.1.1 no such user`
		});

		expect(mailErrorReason(cause)).toBe('recipient_rejected (550)');
	});

	// The database refuses anything else (drizzle migration); this keeps the
	// function and the constraint from drifting apart.
	it('only ever produces values the column accepts', async () => {
		server = await refusingSmtpServer({ rcpt: '550 5.1.1 <x@y.example>: unknown' });
		const reasons = [
			mailErrorReason(await sendError(server.url)),
			mailErrorReason(new StorageObjectNotFound('k')),
			mailErrorReason(new Error('anything')),
			mailErrorReason(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))
		];

		for (const reason of reasons) expect(reason).toMatch(MAIL_ERROR_PATTERN);
	});
});
