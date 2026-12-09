/**
 * The failures every transport knows how to say (operations spec
 * §Operations): a form `fail()` in the console, an HTTP status in the JSON
 * API, a tool error in MCP. Anything else an operation throws is a fault and
 * travels as one.
 */
export type OpErrorCode =
	'not_found' | 'forbidden' | 'invalid' | 'conflict' | 'confirmation_required' | 'precondition';

export interface OpErrorDetail {
	/** The input field at fault: `invalid`, and `conflict` on a taken value. */
	field?: string;
	/** The locale of a translation at fault. */
	locale?: string;
	detail?: string;
	/** Set on `confirmation_required`: what the person confirms or rejects. */
	pendingActionId?: string;
}

export class OpError extends Error {
	readonly code: OpErrorCode;
	readonly field?: string;
	readonly locale?: string;
	readonly detail?: string;
	readonly pendingActionId?: string;

	constructor(code: OpErrorCode, detail: OpErrorDetail = {}) {
		super(detail.detail ? `${code}: ${detail.detail}` : code);
		this.name = 'OpError';
		this.code = code;
		this.field = detail.field;
		this.locale = detail.locale;
		this.detail = detail.detail;
		this.pendingActionId = detail.pendingActionId;
	}

	/** The body every transport sends: the code and whatever names the fault. */
	toJSON(): { code: OpErrorCode } & OpErrorDetail {
		return {
			code: this.code,
			...(this.field !== undefined && { field: this.field }),
			...(this.locale !== undefined && { locale: this.locale }),
			...(this.detail !== undefined && { detail: this.detail }),
			...(this.pendingActionId !== undefined && { pendingActionId: this.pendingActionId })
		};
	}
}
