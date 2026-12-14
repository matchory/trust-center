import { describe, expect, it } from 'vitest';
import { OpError, type OpErrorCode } from '../../src/lib/server/ops/errors';
import { opProblem, PROBLEM_BASE, routeProblem } from '../../src/lib/server/rest/problem';

describe('problem details', () => {
	const cases: [Exclude<OpErrorCode, 'confirmation_required'>, number, string][] = [
		['not_found', 404, 'not-found'],
		['forbidden', 403, 'forbidden'],
		['invalid', 422, 'invalid'],
		['conflict', 409, 'conflict'],
		['precondition', 409, 'precondition']
	];

	it.each(cases)('%s is %i', (code, status, kind) => {
		const { status: got, body } = opProblem(new OpError(code));
		expect(got).toBe(status);
		expect(body).toMatchObject({ type: PROBLEM_BASE + kind, status, code });
	});

	it('a stale conflict is 412 kind stale', () => {
		const { status, body } = opProblem(
			new OpError('conflict', { field: 'expectedUpdatedAt', reason: 'stale' })
		);
		expect(status).toBe(412);
		expect(body).toMatchObject({
			type: PROBLEM_BASE + 'stale',
			code: 'conflict',
			field: 'expectedUpdatedAt',
			reason: 'stale'
		});
	});

	it('carries field, locale, reason and detail', () => {
		const { body } = opProblem(
			new OpError('invalid', { field: 'title', locale: 'de', reason: 'too_long', detail: 'x' })
		);
		expect(body).toMatchObject({ field: 'title', locale: 'de', reason: 'too_long', detail: 'x' });
	});

	it('a route refusal carries its kind and detail', () => {
		expect(routeProblem('precondition-required').status).toBe(428);
		expect(routeProblem('malformed-body', 'not JSON').body).toMatchObject({
			type: PROBLEM_BASE + 'malformed-body',
			status: 400,
			detail: 'not JSON'
		});
		expect(routeProblem('method-not-allowed').status).toBe(405);
		expect(routeProblem('rate-limited').status).toBe(429);
	});

	it('confirmation_required is not a problem', () => {
		expect(() => opProblem(new OpError('confirmation_required'))).toThrow();
	});
});
