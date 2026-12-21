import type { Scope } from '../../scopes';
import type { OpError, OpErrorCode, OpErrorReason } from '../ops/errors';

/** Permanent once released: clients key on it. */
export const PROBLEM_BASE = 'tag:matchory.com,2026:trust-center/problem/';

export type ProblemKind =
	| 'not-found'
	| 'forbidden'
	| 'invalid'
	| 'conflict'
	| 'stale'
	| 'precondition'
	| 'precondition-required'
	| 'unauthorized'
	| 'rate-limited'
	| 'payload-too-large'
	| 'unsupported-media-type'
	| 'method-not-allowed'
	| 'malformed-body'
	| 'unavailable';

export const PROBLEM_STATUS: Record<ProblemKind, number> = {
	'not-found': 404,
	forbidden: 403,
	invalid: 422,
	conflict: 409,
	stale: 412,
	precondition: 409,
	'precondition-required': 428,
	unauthorized: 401,
	'rate-limited': 429,
	'payload-too-large': 413,
	'unsupported-media-type': 415,
	'method-not-allowed': 405,
	'malformed-body': 400,
	unavailable: 503
};

const TITLE: Record<ProblemKind, string> = {
	'not-found': 'Not found',
	forbidden: 'Forbidden',
	invalid: 'Invalid input',
	conflict: 'Conflict',
	stale: 'The row has changed since it was read',
	precondition: 'Precondition failed',
	'precondition-required': 'If-Match is required',
	unauthorized: 'Unauthorized',
	'rate-limited': 'Too many requests',
	'payload-too-large': 'Payload too large',
	'unsupported-media-type': 'Unsupported media type',
	'method-not-allowed': 'Method not allowed',
	'malformed-body': 'Malformed body',
	unavailable: 'Unavailable'
};

export interface Problem {
	type: string;
	title: string;
	status: number;
	detail?: string;
	code?: OpErrorCode;
	field?: string;
	locale?: string;
	reason?: OpErrorReason;
	/** On a `forbidden` for a service principal: the scope its token lacked. */
	scope?: Scope;
}

function problem(kind: ProblemKind, extra: Partial<Problem> = {}) {
	const status = PROBLEM_STATUS[kind];
	return { status, body: { type: PROBLEM_BASE + kind, title: TITLE[kind], status, ...extra } };
}

/** A refusal of the request itself, before any operation ran. */
export function routeProblem(
	kind: ProblemKind,
	detail?: string
): { status: number; body: Problem } {
	return problem(kind, detail === undefined ? {} : { detail });
}

/** A client that lacks the scope an endpoint outside the operations needs. */
export function scopeProblem(scope: Scope): { status: number; body: Problem } {
	return problem('forbidden', { scope });
}

export function opProblem(error: OpError): { status: number; body: Problem } {
	// A pending action is an accepted request, not a failure: the route answers it
	// with a body of its own.
	if (error.code === 'confirmation_required') {
		throw new Error('confirmation_required is not a problem');
	}
	const kind: ProblemKind =
		error.code === 'conflict' && error.reason === 'stale'
			? 'stale'
			: error.code === 'not_found'
				? 'not-found'
				: error.code;
	return problem(kind, {
		code: error.code,
		...(error.field !== undefined && { field: error.field }),
		...(error.locale !== undefined && { locale: error.locale }),
		...(error.reason !== undefined && { reason: error.reason }),
		...(error.detail !== undefined && { detail: error.detail }),
		...(error.scope !== undefined && { scope: error.scope })
	});
}
