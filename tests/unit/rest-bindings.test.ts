import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { listOperations } from '../../src/lib/server/ops/index';
import {
	matchRoute,
	NOT_OVER_HTTP,
	pathParams,
	REST_BINDINGS
} from '../../src/lib/server/rest/bindings';

const ID = '2f0e7c6a-4b1d-4a53-9a0e-6c1f8d3b9a11';

describe('REST bindings', () => {
	it('every operation is bound exactly once or listed as not over HTTP', () => {
		const operations = listOperations();
		expect(operations).toHaveLength(102);
		for (const op of operations) {
			const bound = REST_BINDINGS.filter((binding) => binding.operation === op.name).length;
			expect(bound + (NOT_OVER_HTTP.includes(op.name) ? 1 : 0), op.name).toBe(1);
		}
		for (const binding of REST_BINDINGS) {
			expect(
				operations.map((op) => op.name),
				binding.operation
			).toContain(binding.operation);
		}
	});

	it('no two bindings share a method and path', () => {
		const keys = REST_BINDINGS.map((binding) => `${binding.method} ${binding.path}`);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("every path parameter names a field of the operation's input", () => {
		for (const binding of REST_BINDINGS) {
			const op = listOperations().find((candidate) => candidate.name === binding.operation)!;
			const schema = z.toJSONSchema(op.input, { io: 'input' }) as {
				properties?: Record<string, unknown>;
			};
			for (const param of pathParams(binding.path)) {
				expect(Object.keys(schema.properties ?? {}), `${binding.operation} ${param}`).toContain(
					param
				);
			}
		}
	});

	it("a GET binding's operation needs no input beyond its path parameters", () => {
		for (const binding of REST_BINDINGS.filter((candidate) => candidate.method === 'GET')) {
			const op = listOperations().find((candidate) => candidate.name === binding.operation)!;
			const required =
				(z.toJSONSchema(op.input, { io: 'input' }) as { required?: string[] }).required ?? [];
			const extra = required.filter((field) => !pathParams(binding.path).includes(field));
			expect(extra, binding.operation).toEqual([]);
		}
	});

	it('pathParams lists the parameters in order', () => {
		expect(pathParams('/answers/{id}/variants/{variantId}')).toEqual(['id', 'variantId']);
		expect(pathParams('/controls')).toEqual([]);
	});
});

describe('matchRoute', () => {
	it('a literal beats a parameter', () => {
		expect(matchRoute('GET', '/answers/gaps')).toMatchObject({
			binding: { operation: 'answers.list_gaps' },
			params: {}
		});
		expect(matchRoute('GET', `/answers/${ID}`)).toMatchObject({
			binding: { operation: 'answers.get' },
			params: { id: ID }
		});
		expect(matchRoute('DELETE', `/answers/gaps/${ID}`)).toMatchObject({
			binding: { operation: 'answers.dismiss_gap' },
			params: { id: ID }
		});
		expect(matchRoute('POST', '/answers/search')).toMatchObject({
			binding: { operation: 'answers.search' }
		});
	});

	it('another method on a known path gives its allow list', () => {
		expect(matchRoute('PATCH', `/controls/${ID}`)).toEqual({ allow: ['GET', 'PUT', 'DELETE'] });
		expect(matchRoute('PUT', '/answers/gaps')).toEqual({ allow: ['GET', 'POST'] });
	});

	it('an unknown path, a trailing slash or an empty segment does not match', () => {
		expect(matchRoute('GET', '/nothing')).toBeNull();
		expect(matchRoute('GET', '/controls/')).toBeNull();
		expect(matchRoute('GET', `/controls//${ID}`)).toBeNull();
		expect(matchRoute('GET', '')).toBeNull();
	});

	it('names every parameter of a nested path', () => {
		expect(matchRoute('DELETE', `/documents/${ID}/files/f1`)).toMatchObject({
			binding: { operation: 'documents.delete_file' },
			params: { documentId: ID, fileId: 'f1' }
		});
		expect(matchRoute('DELETE', `/control-groups/${ID}/translations/en`)).toMatchObject({
			binding: { operation: 'control_groups.delete_translation' },
			params: { id: ID, locale: 'en' }
		});
		expect(matchRoute('DELETE', `/agreement-versions/${ID}/body/de`)).toMatchObject({
			binding: { operation: 'agreements.delete_body' },
			params: { versionId: ID, locale: 'de' }
		});
	});
});
