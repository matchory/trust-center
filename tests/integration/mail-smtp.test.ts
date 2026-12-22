import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { PDFDocument } from 'pdf-lib';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSmtpMailer } from '../../src/lib/server/mail/smtp';
import { blankPdf } from '../helpers/pdf';
import type { MailAdapter } from '../../src/lib/server/mail';

const FROM = 'trust-center@test.invalid';
const TO = 'signer@acme.example';

// Deliberately not ASCII: the header or the body can arrive mangled while the attachment is fine.
const SUBJECT = 'Ihre unterzeichnete Vereinbarung: Gegenseitige Geheimhaltungsvereinbarung';
const BODY = 'Bewahren Sie ihn für Ihre Unterlagen auf. Grüße aus München.';

interface MailpitAttachment {
	PartID: string;
	FileName: string;
	ContentType: string;
	Size: number;
	Checksums: { SHA256: string };
}

interface MailpitMessage {
	ID: string;
	MessageID: string;
	Subject: string;
	Text: string;
	To: { Address: string }[];
	From: { Address: string };
	Attachments: MailpitAttachment[];
}

// Read from compose.dev.yaml, so Dependabot bumps one tag.
const MAILPIT_IMAGE = (() => {
	const compose = readFileSync(new URL('../../compose.dev.yaml', import.meta.url), 'utf8');
	const image = /^\s*image:\s*(axllent\/mailpit:\S+)\s*$/m.exec(compose)?.[1];
	if (!image) throw new Error('compose.dev.yaml names no axllent/mailpit image');
	return image;
})();

let container: StartedTestContainer;
let api: string;
let mailer: MailAdapter;

beforeAll(async () => {
	container = await new GenericContainer(MAILPIT_IMAGE)
		.withExposedPorts(1025, 8025)
		.withWaitStrategy(Wait.forHttp('/readyz', 8025))
		.start();

	api = `http://${container.getHost()}:${container.getMappedPort(8025)}/api/v1`;
	mailer = createSmtpMailer(`smtp://${container.getHost()}:${container.getMappedPort(1025)}`);
}, 120_000);

afterAll(async () => {
	await container?.stop();
});

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Polled: a 250 means accepted, not yet indexed. */
async function delivered(providerId: string | undefined): Promise<MailpitMessage> {
	expect(providerId).toMatch(/^<[^<>@\s]+@[^<>@\s]+>$/);
	// Mailpit stores the Message-ID without its angle brackets.
	const messageId = providerId!.slice(1, -1);

	for (let attempt = 0; attempt < 50; attempt++) {
		const list = (await (await fetch(`${api}/messages?limit=200`)).json()) as {
			messages: { ID: string; MessageID: string }[];
		};
		const found = list.messages.find((message) => message.MessageID === messageId);
		if (found) return (await (await fetch(`${api}/message/${found.ID}`)).json()) as MailpitMessage;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}

	throw new Error(`no message with Message-ID ${messageId} reached the SMTP server`);
}

async function part(message: MailpitMessage, attachment: MailpitAttachment): Promise<Uint8Array> {
	const response = await fetch(`${api}/message/${message.ID}/part/${attachment.PartID}`);
	expect(response.status).toBe(200);
	return new Uint8Array(await response.arrayBuffer());
}

describe('createSmtpMailer', () => {
	it('delivers the acceptance record byte-identically, and returns the real message id', async () => {
		const pdf = await blankPdf(2);

		const { providerId } = await mailer.send({
			to: TO,
			from: FROM,
			subject: SUBJECT,
			text: BODY,
			attachments: [{ filename: 'acceptance.pdf', contentType: 'application/pdf', content: pdf }]
		});

		const message = await delivered(providerId);
		expect(message.To.map((address) => address.Address)).toEqual([TO]);
		expect(message.From.Address).toBe(FROM);
		expect(message.Subject).toBe(SUBJECT);
		expect(message.Text.trim()).toBe(BODY);

		expect(message.Attachments).toHaveLength(1);
		const [attachment] = message.Attachments;
		expect(attachment!.FileName).toBe('acceptance.pdf');
		expect(attachment!.ContentType).toBe('application/pdf');
		expect(attachment!.Size).toBe(pdf.byteLength);
		// The server's own digest, so byte identity does not rest on this test's download alone.
		expect(attachment!.Checksums.SHA256).toBe(sha256(pdf));

		const received = await part(message, attachment!);
		expect(sha256(received)).toBe(sha256(pdf));
		expect((await PDFDocument.load(received)).getPageCount()).toBe(2);
	});

	it('keeps two attachments distinct rather than collapsing them', async () => {
		const first = new TextEncoder().encode('%PDF-1.7 first\u0000ÿ');
		const second = await blankPdf(1);

		const { providerId } = await mailer.send({
			to: TO,
			from: FROM,
			subject: 'Two records',
			text: 'Two.',
			attachments: [
				{ filename: 'acceptance.pdf', contentType: 'application/pdf', content: first },
				{ filename: 'agreement.pdf', contentType: 'application/pdf', content: second }
			]
		});

		const message = await delivered(providerId);
		expect(message.Attachments.map((attachment) => attachment.FileName)).toEqual([
			'acceptance.pdf',
			'agreement.pdf'
		]);
		expect(sha256(await part(message, message.Attachments[0]!))).toBe(sha256(first));
		expect(sha256(await part(message, message.Attachments[1]!))).toBe(sha256(second));
	});

	it('sends a mail with no attachments at all', async () => {
		const { providerId } = await mailer.send({
			to: TO,
			from: FROM,
			subject: 'Bestätigen Sie Ihre Anfrage',
			text: 'https://trust.example/de/access/verify?token=x'
		});

		const message = await delivered(providerId);
		expect(message.Attachments).toEqual([]);
		expect(message.Text).toContain('https://trust.example/de/access/verify?token=x');
	});

	it('rejects when the SMTP server is unreachable', async () => {
		const unreachable = createSmtpMailer(`smtp://127.0.0.1:${await closedPort()}`);

		await expect(unreachable.send({ to: TO, from: FROM, subject: 'x', text: 'x' })).rejects.toThrow(
			/ECONNREFUSED|connect/i
		);
	});
});

async function closedPort(): Promise<number> {
	const server = createServer();

	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (typeof address === 'string' || address === null) {
				reject(new Error('no port was assigned'));
				return;
			}
			server.close(() => resolve(address.port));
		});
	});
}
