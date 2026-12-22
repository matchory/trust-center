import { SpanKind } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';
import { outboundEmail } from '../db/schema';
import { mailErrorReason } from './errors';
import { renderTemplate } from './templates';
import { withSpan } from '../telemetry';
import type { MailContext, MailPayload, MailTemplate } from './templates';
import type { MailAdapter, MailAttachment, OutgoingMail } from './index';
import type { StorageAdapter } from '../storage';
import type { Db } from '../db';

const MAX_ATTEMPTS = 5;

export async function enqueueEmail(
	db: Db,
	input: { to: string; template: MailTemplate; locale: string; payload: MailPayload }
): Promise<void> {
	await db.insert(outboundEmail).values({
		to: input.to,
		template: input.template,
		locale: input.locale,
		payload: input.payload
	});
}

export async function pendingCount(db: Db): Promise<number> {
	const rows = (await db.execute(
		sql`SELECT count(*)::int AS depth FROM outbound_email WHERE status = 'pending'`
	)) as unknown as { depth: number }[];

	return rows[0]?.depth ?? 0;
}

interface ClaimedRow {
	id: string;
	to: string;
	template: MailTemplate;
	locale: string;
	payload: MailPayload;
	attempts: number;
}

// The claim pushes each row's next attempt ahead, so a crash mid-send is not retried on the next
// tick.
export async function drainOutbox(
	db: Db,
	options: {
		limit: number;
		mailer: MailAdapter;
		from: string;
		storage: StorageAdapter;
		context: MailContext;
	}
): Promise<{ sent: number; failed: number }> {
	const claimed = await db.transaction(async (tx) => {
		const rows = (await tx.execute(sql`
			SELECT id, "to", template, locale, payload, attempts
			FROM outbound_email
			WHERE status = 'pending' AND next_attempt_at <= now()
				-- A question waits seven days for a mail server, then is withdrawn
				-- (expireUnsentQuestions). That sweep runs every six hours, so the
				-- drain is what keeps the console's "seven days" exact.
				AND NOT (template = 'request_question' AND created_at < now() - interval '7 days')
			ORDER BY next_attempt_at
			LIMIT ${options.limit}
			FOR UPDATE SKIP LOCKED
		`)) as unknown as ClaimedRow[];

		if (rows.length > 0) {
			await tx.execute(sql`
				UPDATE outbound_email
				SET next_attempt_at = now() + interval '5 minutes'
				WHERE id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[])
			`);
		}

		return rows;
	});

	if (claimed.length === 0) return { sent: 0, failed: 0 };

	const { mailer, from, storage, context } = options;
	let sent = 0;
	let failed = 0;

	for (const row of claimed) {
		try {
			const rendered = renderTemplate(row.template, row.locale, row.payload, context);
			// Before the send, so a missing object fails the row instead of mailing without its
			// attachment.
			const attachments = await resolveAttachments(storage, row.payload);

			const { providerId } = await withSpan(
				'mail send',
				// Never `row.to`: `purgeRequester` cannot reach telemetry.
				{ 'mail.template': row.template, 'mail.locale': row.locale },
				() =>
					mailer.send({
						to: row.to,
						from,
						replyTo: typeof row.payload.replyTo === 'string' ? row.payload.replyTo : undefined,
						subject: rendered.subject,
						text: rendered.text,
						attachments
					}),
				SpanKind.CLIENT
			);

			await db.execute(sql`
				UPDATE outbound_email
				SET status = 'sent', sent_at = now(), provider_id = ${providerId ?? null},
				    attempts = attempts + 1, last_error = NULL
				WHERE id = ${row.id}::uuid
			`);
			sent++;
		} catch (cause) {
			const attempts = Number(row.attempts) + 1;
			const giveUp = attempts >= MAX_ATTEMPTS;
			// Never the server's sentence: a bounce names the recipient, and this outlives the purge.
			const reason = mailErrorReason(cause);

			await db.execute(sql`
				UPDATE outbound_email
				SET status = ${giveUp ? 'failed' : 'pending'},
				    attempts = ${attempts},
				    last_error = ${reason},
				    next_attempt_at = now() + make_interval(mins => ${2 ** (attempts - 1)})
				WHERE id = ${row.id}::uuid
			`);
			failed++;
		}
	}

	return { sent, failed };
}

async function resolveAttachments(
	storage: StorageAdapter,
	payload: MailPayload
): Promise<OutgoingMail['attachments']> {
	const spec = payload.attachments;
	if (!Array.isArray(spec) || spec.length === 0) return undefined;

	return Promise.all(
		(spec as readonly MailAttachment[]).map(async (attachment) => ({
			filename: attachment.filename,
			contentType: attachment.contentType,
			content: new Uint8Array(
				await new Response(await storage.stream(attachment.storageKey)).arrayBuffer()
			)
		}))
	);
}
