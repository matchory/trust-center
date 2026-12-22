import type { Scope } from '../../scopes';

export type OpErrorCode =
	'not_found' | 'forbidden' | 'invalid' | 'conflict' | 'confirmation_required' | 'precondition';

/**
 * `not_removable`: a stored translation sent empty. `outdated`: a waiting request whose input an
 * upgrade changed. `stale`: a version that is no longer the row's.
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
	field?: string;
	locale?: string;
	detail?: string;
	reason?: OpErrorReason;
	pendingActionId?: string;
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
