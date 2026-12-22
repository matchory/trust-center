/** RFC 5424 §6.2.1, without the facilities reserved to the system. */
export const SYSLOG_FACILITIES = [
	'user',
	'daemon',
	'auth',
	'syslog',
	'authpriv',
	'ftp',
	'local0',
	'local1',
	'local2',
	'local3',
	'local4',
	'local5',
	'local6',
	'local7'
] as const;

const FACILITY_CODES: Record<(typeof SYSLOG_FACILITIES)[number], number> = {
	user: 1,
	daemon: 3,
	auth: 4,
	syslog: 5,
	authpriv: 10,
	ftp: 11,
	local0: 16,
	local1: 17,
	local2: 18,
	local3: 19,
	local4: 20,
	local5: 21,
	local6: 22,
	local7: 23
};

const SEVERITY_NOTICE = 5;

/** RFC 5424 §6.2 length caps: a strict receiver rejects a longer field. */
const MAX_HOSTNAME = 255;
const MAX_APP_NAME = 48;
const MAX_PROC_ID = 128;
const MAX_MSG_ID = 32;

export const APP_NAME = 'trustcenter';

export function facilityCode(name: string): number {
	const code = (FACILITY_CODES as Record<string, number | undefined>)[name];
	if (code === undefined) throw new Error(`unknown syslog facility: ${name}`);

	return code;
}

export interface MessageParams {
	facility: string;
	hostname: string;
	procId: string;
	msgId: string;
	timestamp: Date;
	message: string;
}

/** `-` rather than an invalid field, since a strict receiver would drop the message. */
function field(value: string, max: number): string {
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > max) return '-';

	return /^[\x21-\x7e]+$/.test(trimmed) ? trimmed : '-';
}

export function buildMessage(params: MessageParams): string {
	const pri = facilityCode(params.facility) * 8 + SEVERITY_NOTICE;
	const header = [
		`<${pri}>1`,
		params.timestamp.toISOString(),
		field(params.hostname, MAX_HOSTNAME),
		field(APP_NAME, MAX_APP_NAME),
		field(params.procId, MAX_PROC_ID),
		field(params.msgId, MAX_MSG_ID),
		// No structured data: a private SD-ID needs a registered enterprise number.
		'-'
	].join(' ');

	// RFC 5424 §6.4: the BOM marks MSG as UTF-8. An escape, as the character is invisible.
	return `${header} \ufeff${params.message}`;
}

export class MessageTooLarge extends Error {
	constructor(readonly bytes: number) {
		super('message exceeds the configured maximum');
		this.name = 'MessageTooLarge';
	}
}

/** RFC 6587: counts bytes, not characters, or the receiver loses sync for good. */
export function frame(message: string): Buffer {
	const body = Buffer.from(message, 'utf8');

	return Buffer.concat([Buffer.from(`${body.byteLength} `, 'ascii'), body]);
}
