import { and, eq, isNull, sql } from 'drizzle-orm';
import { outboundEmail, requester } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import type { Db } from '../db';
import type { MailContext, MailPayload, MailTemplate } from './templates';

/**
 * `link`: the mail is nothing but a link, and worthless once that has expired. `renewed`: news with a
 * sign-in link, which a late mail gets anew. `question`: withdrawn by its own rules.
 */
export const MAIL_VALIDITY: Record<MailTemplate, 'link' | 'renewed' | 'question' | 'lasting'> = {
	verify_request: 'link',
	sign_in: 'link',
	subscription_confirm: 'link',
	request_approved: 'renewed',
	request_acceptance_required: 'renewed',
	request_approved_unavailable: 'renewed',
	invite: 'renewed',
	access_started: 'renewed',
	request_question: 'question',
	request_denied: 'lasting',
	grant_expiring: 'lasting',
	acceptance_expiring: 'lasting',
	staff_new_request: 'lasting',
	staff_content_attention: 'lasting',
	nda_record: 'lasting',
	subscription_notice: 'lasting',
	subscription_already: 'lasting'
};

const ABOUT_ACCESS: MailTemplate[] = [
	'request_approved',
	'request_acceptance_required',
	'request_approved_unavailable',
	'invite',
	'access_started',
	'grant_expiring',
	'acceptance_expiring'
];
const ABOUT_A_SUBSCRIPTION: MailTemplate[] = ['subscription_notice', 'subscription_already'];

export const templateIn = (templates: readonly MailTemplate[]) =>
	sql`${outboundEmail.template} IN (${sql.join(
		templates.map((template) => sql`${template}`),
		sql`, `
	)})`;

/**
 * False once the access was revoked or the subscription ended that the mail is about. Columns are
 * spelled out: drizzle drops the table's name in a query of one table.
 */
export const stillConcernsRecipient = sql<boolean>`CASE
	WHEN ${templateIn(ABOUT_ACCESS)} THEN EXISTS (
		SELECT 1 FROM access_grant g JOIN requester r ON r.id = g.requester_id
		WHERE r.email = outbound_email."to" AND g.revoked_at IS NULL
	)
	WHEN ${templateIn(ABOUT_A_SUBSCRIPTION)} THEN EXISTS (
		SELECT 1 FROM subscription s
		WHERE s.email = outbound_email."to" AND s.confirmed_at IS NOT NULL
	)
	ELSE true
END`;

export const LINK_TEMPLATES = (Object.keys(MAIL_VALIDITY) as MailTemplate[]).filter(
	(template) => MAIL_VALIDITY[template] === 'link'
);

/** `day` is the last day, `YYYY-MM-DD`, on which what the mail says is true. */
export function dayHasPassed(day: unknown, now = new Date()): boolean {
	return typeof day === 'string' && day !== '' && day < now.toISOString().slice(0, 10);
}

/**
 * The payload to send now, or why there is none: `expired` when its time has passed, `withdrawn` when
 * it no longer concerns the recipient.
 */
export async function payloadToSend(
	db: Db,
	row: {
		id: string;
		to: string;
		template: MailTemplate;
		locale: string;
		payload: MailPayload;
		ageMinutes: number;
	},
	context: MailContext
): Promise<MailPayload | 'expired' | 'withdrawn'> {
	const { payload, ageMinutes } = row;
	if (dayHasPassed(payload.expiresAt) || dayHasPassed(payload.dueAt)) return 'expired';

	const validity = MAIL_VALIDITY[row.template];
	if (ageMinutes < 1) return payload;
	const [mail] = await db
		.select({ concerns: stillConcernsRecipient })
		.from(outboundEmail)
		.where(eq(outboundEmail.id, row.id));
	if (!mail?.concerns) return 'withdrawn';

	if (validity === 'link') {
		const left = Number(payload.linkTtlMinutes ?? context.linkTtlMinutes) - ageMinutes;
		return left < 1 ? 'expired' : { ...payload, linkTtlMinutes: left };
	}

	if (validity !== 'renewed') return payload;

	const url = await freshSignInUrl(db, row, context);
	return url === null ? 'withdrawn' : { ...payload, url, linkTtlMinutes: context.linkTtlMinutes };
}

async function freshSignInUrl(
	db: Db,
	row: { to: string; locale: string },
	context: MailContext
): Promise<string | null> {
	return db.transaction(async (tx) => {
		const [person] = await tx
			.select({ id: requester.id })
			.from(requester)
			.where(and(eq(requester.email, row.to), isNull(requester.purgedAt)))
			.for('share');
		if (!person) return null;

		const { token } = await issueMagicLink(tx, {
			purpose: 'sign_in',
			requesterId: person.id,
			ttlMinutes: context.linkTtlMinutes
		});
		return magicLinkUrl(context.baseUrl, row.locale, { token, purpose: 'sign_in' });
	});
}
