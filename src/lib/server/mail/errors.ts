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

/** Digits only: the rest of the line is the server's words, which can name the recipient. */
const ENHANCED_STATUS = /^\d{3}[ -]([245]\.\d{1,3}\.\d{1,3})(?=\s|$)/;

/** Trying again cannot help: the server knows no such recipient, or the attachment is gone. */
export function isPermanentMailError(cause: unknown): boolean {
	const reason = mailErrorReason(cause);
	return reason === 'attachment_missing' || /^recipient_rejected \(5/.test(reason);
}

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
