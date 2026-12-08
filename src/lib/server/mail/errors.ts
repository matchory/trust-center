import { StorageObjectNotFound } from '../storage';

export { MAIL_ERROR_PATTERN, MAIL_ERROR_REASONS } from '../db/schema/mail';

const CONNECTION_CODES = new Set([
	'ECONNECTION',
	'ESOCKET',
	'EDNS',
	'ETLS',
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'EHOSTUNREACH',
	'ENETUNREACH'
]);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ETIMEOUT']);
const RECIPIENT_REPLIES = new Set([550, 551, 553]);

/**
 * Only the leading enhanced status of a reply, and only its digits: the rest
 * of the line is the server's own words, which is where the address is.
 */
const ENHANCED_STATUS = /^\d{3}[ -]([245]\.\d{1,3}\.\d{1,3})(?=\s|$)/;

/**
 * The `last_error` value for a failed send, from `MAIL_ERROR_REASONS`. Reads
 * nodemailer's `code`, `responseCode` and the enhanced status at the head of
 * `response`, and nothing else of what the server said.
 */
export function mailErrorReason(cause: unknown): string {
	if (cause instanceof StorageObjectNotFound) return 'attachment_missing';
	if (typeof cause !== 'object' || cause === null) return 'other';

	const { code, responseCode, response } = cause as {
		code?: unknown;
		responseCode?: unknown;
		response?: unknown;
	};

	const reply =
		typeof responseCode === 'number' &&
		Number.isInteger(responseCode) &&
		responseCode >= 200 &&
		responseCode <= 599
			? responseCode
			: null;
	const enhanced =
		reply !== null && typeof response === 'string'
			? (ENHANCED_STATUS.exec(response)?.[1] ?? null)
			: null;
	const codes = reply === null ? '' : ` (${reply}${enhanced ? ` ${enhanced}` : ''})`;

	if (code === 'EAUTH') return `auth_failed${codes}`;
	if (typeof code === 'string' && TIMEOUT_CODES.has(code)) return 'timeout';
	if (typeof code === 'string' && CONNECTION_CODES.has(code)) return 'connection';

	if (reply !== null) {
		const addressing = enhanced !== null ? enhanced.split('.')[1] === '1' : null;
		const recipient = addressing ?? (code === 'EENVELOPE' && RECIPIENT_REPLIES.has(reply));
		return `${recipient ? 'recipient_rejected' : 'rejected'}${codes}`;
	}

	return 'other';
}
