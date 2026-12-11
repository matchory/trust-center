import type { OpErrorCode } from './errors';

/**
 * The status each failure is said with in the JSON API (operations spec
 * §Transports). The body is the same `OpError` an MCP client reads, so a client
 * tells `conflict` from `precondition` by the code, not the status.
 * `confirmation_required` is a 202: the request was accepted and waits for its
 * person.
 */
export const OP_ERROR_STATUS: Record<OpErrorCode, number> = {
	invalid: 400,
	forbidden: 403,
	not_found: 404,
	conflict: 409,
	precondition: 409,
	confirmation_required: 202
};
