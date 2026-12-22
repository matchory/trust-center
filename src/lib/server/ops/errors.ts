import type { Scope } from '../../scopes';

/**
 * The failures every transport knows how to say (operations spec
 * §Operations): a form `fail()` in the console, an HTTP status in the JSON
 * API, a tool error in MCP. Anything else an operation throws is a fault and
 * travels as one.
 */
export type OpErrorCode =
	'not_found' | 'forbidden' | 'invalid' | 'conflict' | 'confirmation_required' | 'precondition';

/**
 * Why an `invalid` input or a `conflict` was refused, where a transport words
 * it: a text past its bound, a list past its bound, a NUL, a stored translation
 * sent empty (`not_removable`: none can be removed), a waiting request an
 * earlier version stored that no longer says what was asked (`outdated`), or a
 * version that is no longer the row's (`stale`, which the JSON API answers differently from
 * a taken value). A code rather than the schema's message, so rewording a
 * message cannot change what a page says.
 */
export const OP_ERROR_REASONS = [
	'too_long',
	'too_many',
	'nul',
	'not_removable',
	'outdated',
	'stale'
] as const;
export type OpErrorReason = (typeof OP_ERROR_REASONS)[number];

export interface OpErrorDetail {
	/** The input field at fault: `invalid`, and `conflict` on a taken value. */
	field?: string;
	/** The locale of a translation at fault. */
	locale?: string;
	detail?: string;
	/** Set on some `invalid` and on a stale `conflict`: see `OpErrorReason`. */
	reason?: OpErrorReason;
	/** Set on `confirmation_required`: what the person confirms or rejects. */
	pendingActionId?: string;
	/** Set on `forbidden` when a service principal lacks this scope. */
	scope?: Scope;
}

export class OpError extends Error {
	readonly code: OpErrorCode;
	readonly field?: string;
	readonly locale?: string;
	readonly detail?: string;
	readonly reason?: OpErrorReason;
	readonly pendingActionId?: string;
	readonly scope?: Scope;

	constructor(code: OpErrorCode, detail: OpErrorDetail = {}) {
		super(detail.detail ? `${code}: ${detail.detail}` : code);
		this.name = 'OpError';
		this.code = code;
		this.field = detail.field;
		this.locale = detail.locale;
		this.detail = detail.detail;
		this.reason = detail.reason;
		this.pendingActionId = detail.pendingActionId;
		this.scope = detail.scope;
	}

	/** The body every transport sends: the code and whatever names the fault. */
	toJSON(): { code: OpErrorCode } & OpErrorDetail {
		return {
			code: this.code,
			...(this.field !== undefined && { field: this.field }),
			...(this.locale !== undefined && { locale: this.locale }),
			...(this.detail !== undefined && { detail: this.detail }),
			...(this.reason !== undefined && { reason: this.reason }),
			...(this.pendingActionId !== undefined && { pendingActionId: this.pendingActionId }),
			...(this.scope !== undefined && { scope: this.scope })
		};
	}
}
