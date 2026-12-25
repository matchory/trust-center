import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { recordEvent, type StaffAct } from '../audit';
import { outboundEmail } from '../db/schema';
import type { Db } from '../db';
import type { MailErrorReason } from '../db/schema/mail';
import type { MailTemplate } from './templates';
import {
	dayHasPassed,
	LINK_TEMPLATES,
	MAIL_VALIDITY,
	stillConcernsRecipient,
	templateIn
} from './validity';

/** Attempts, so about a quarter of an hour: a server that greylists is no news. */
const RETRYING_FROM = 5;
const LISTED_DAYS = 7;
const LIST_LIMIT = 200;

// A mail withdrawn on purpose has no error, or the purge's. A mistyped address on a public form is
// the visitor's to correct, and anyone can send one.
const lost = sql`(
	${outboundEmail.status} = 'failed'
	AND ${outboundEmail.lastError} <> 'requester purged'
	AND ${outboundEmail.nextAttemptAt} > now() - make_interval(days => ${LISTED_DAYS})
	AND NOT (${templateIn(LINK_TEMPLATES)} AND ${outboundEmail.lastError} LIKE 'recipient_rejected%')
)`;
const retrying = sql`(
	${outboundEmail.status} = 'pending' AND ${outboundEmail.attempts} >= ${RETRYING_FROM}
)`;
const undelivered = sql`${lost} OR ${retrying}`;

export async function countUndelivered(db: Db): Promise<{ failed: number; retrying: number }> {
	const [row] = await db
		.select({
			failed: sql<number>`count(*) FILTER (WHERE ${lost})::int`,
			retrying: sql<number>`count(*) FILTER (WHERE ${retrying})::int`
		})
		.from(outboundEmail)
		.where(undelivered);
	return row!;
}

export interface UndeliveredMail {
	id: string;
	/** Empty once the person has been erased. */
	to: string;
	template: MailTemplate;
	state: 'failed' | 'retrying';
	reason: MailErrorReason;
	/** The server's reply code and enhanced status, `550 5.1.1`. */
	codes: string | null;
	queuedAt: Date;
	resendable: boolean;
}

const columns = {
	id: outboundEmail.id,
	to: outboundEmail.to,
	template: outboundEmail.template,
	status: outboundEmail.status,
	lastError: outboundEmail.lastError,
	queuedAt: outboundEmail.createdAt,
	// Never the payload itself: it holds sign-in links.
	hasContent: sql<boolean>`${outboundEmail.payload} <> '{}'::jsonb`,
	concerns: stillConcernsRecipient,
	expiresAt: sql<string | null>`${outboundEmail.payload}->>'expiresAt'`,
	dueAt: sql<string | null>`${outboundEmail.payload}->>'dueAt'`
};

function resendable(row: {
	to: string;
	template: string;
	status: string;
	hasContent: boolean;
	concerns: boolean;
	expiresAt: string | null;
	dueAt: string | null;
}): boolean {
	const validity = MAIL_VALIDITY[row.template as MailTemplate];
	return (
		row.status === 'failed' &&
		row.to !== '' &&
		row.hasContent &&
		row.concerns &&
		validity !== 'link' &&
		validity !== 'question' &&
		!dayHasPassed(row.expiresAt) &&
		!dayHasPassed(row.dueAt)
	);
}

export async function listUndelivered(db: Db): Promise<UndeliveredMail[]> {
	const rows = await db
		.select(columns)
		.from(outboundEmail)
		.where(undelivered)
		.orderBy(desc(outboundEmail.createdAt), outboundEmail.id)
		.limit(LIST_LIMIT);

	return rows.map((row) => {
		const [, reason, codes] = /^(\w+)(?: \((.+)\))?$/.exec(row.lastError ?? 'other')!;
		return {
			id: row.id,
			to: row.to,
			template: row.template as MailTemplate,
			state: row.status === 'failed' ? 'failed' : 'retrying',
			reason: reason as MailErrorReason,
			codes: codes ?? null,
			queuedAt: row.queuedAt,
			resendable: resendable(row)
		};
	});
}

/** False when there is no such mail, or it is no longer one that can be sent again. */
export async function resendMail(db: Db, id: string, act: StaffAct): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select(columns)
			.from(outboundEmail)
			.where(and(eq(outboundEmail.id, id), lost, ne(outboundEmail.to, '')))
			.for('update');
		if (!row || !resendable(row)) return false;

		await tx
			.update(outboundEmail)
			.set({ status: 'pending', attempts: 0, lastError: null, nextAttemptAt: sql`now()` })
			.where(eq(outboundEmail.id, id));
		await recordEvent(tx, {
			action: 'mail.resent',
			actor: { type: 'staff', id: act.staffId },
			subjectType: 'mail',
			subjectId: id,
			ip: act.ip,
			ua: act.ua,
			meta: { template: row.template }
		});
		return true;
	});
}
