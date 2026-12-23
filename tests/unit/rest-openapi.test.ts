import { describe, expect, it } from 'vitest';
import { SCOPES } from '../../src/lib/scopes';
import { listOperations } from '../../src/lib/server/ops/index';
import { pathParams, REST_BINDINGS } from '../../src/lib/server/rest/bindings';
import { openApiDocument } from '../../src/lib/server/rest/openapi';
import { PROBLEM_BASE, PROBLEM_STATUS } from '../../src/lib/server/rest/problem';

const BASE = 'https://trust.example.com';

type Op = {
	operationId: string;
	summary: string;
	description: string;
	'x-required-role': string;
	parameters?: { name: string; in: string; required: boolean }[];
	requestBody?: {
		required: boolean;
		content: Record<
			string,
			{ schema: { required: string[]; properties: Record<string, { format?: string }> } }
		>;
	};
	responses: Record<string, { headers?: Record<string, unknown> }>;
};
const document = openApiDocument(BASE, listOperations()) as unknown as {
	openapi: string;
	servers: { url: string }[];
	info: { description: string };
	paths: Record<string, Record<string, Op>>;
	components: { schemas: { Problem: { properties: { type: { enum: string[] } } } } };
};
const at = (method: string, path: string) => document.paths[path]![method]!;

describe('the OpenAPI document', () => {
	it('describes the upload as multipart, not as the base64 of its MCP summary', () => {
		const { description } = at('post', '/documents/{documentId}/files');
		expect(description).toContain('multipart');
		expect(description).not.toContain('contentBase64');
	});

	it('publishes no `not` in any schema', () => {
		const text = JSON.stringify(document.paths);
		expect(text).not.toContain('"not"');
	});

	it('every binding appears once, under its method and path', () => {
		expect(document.openapi).toBe('3.1.0');
		expect(document.servers).toEqual([{ url: `${BASE}/api/v2` }]);
		const described = Object.entries(document.paths).flatMap(([path, methods]) =>
			Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`)
		);
		expect(described.sort()).toEqual(
			[
				...REST_BINDINGS.map((binding) => `${binding.method} ${binding.path}`),
				'GET /activity',
				'GET /facts',
				'PUT /facts'
			].sort()
		);
	});

	it('operationId is the operation name, with its title, sentence and role', () => {
		const byName = new Map(listOperations().map((op) => [op.name, op]));
		for (const binding of REST_BINDINGS) {
			const op = byName.get(binding.operation)!;
			const described = at(binding.method.toLowerCase(), binding.path);
			expect(described.operationId).toBe(op.name);
			expect(described.summary).toBe(op.title);
			if (!binding.upload) expect(described.description).toBe(op.summary);
			expect(described['x-required-role']).toBe(op.role);
			for (const name of pathParams(binding.path)) {
				expect(described.parameters).toContainEqual(
					expect.objectContaining({ name, in: 'path', required: true })
				);
			}
		}
	});

	it('controls.update has a required If-Match and no expectedUpdatedAt or id in its body', () => {
		const update = at('put', '/controls/{id}');
		expect(update.parameters).toContainEqual(
			expect.objectContaining({ name: 'If-Match', in: 'header', required: true })
		);
		const schema = update.requestBody!.content['application/json']!.schema;
		expect(schema.properties).not.toHaveProperty('expectedUpdatedAt');
		expect(schema.properties).not.toHaveProperty('id');
		expect(schema.required).not.toContain('expectedUpdatedAt');
		expect(schema.required).not.toContain('id');
		expect(update.responses).toHaveProperty('412');
		expect(update.responses).toHaveProperty('428');
	});

	it('each operation names its scope, and its strong one', () => {
		const update = at('put', '/controls/{id}') as unknown as Record<string, unknown>;
		expect(update.security).toEqual([{ oauth: ['content:write'] }, { bearer: [] }]);
		expect(update['x-strong-scope']).toBe('content:publish');
		const reviewed = at('post', '/answers/{id}/review') as unknown as Record<string, unknown>;
		expect(reviewed.security).toEqual([{ oauth: [] }]);
		expect(reviewed).not.toHaveProperty('x-strong-scope');
	});

	it('the oauth scheme offers client credentials with each scope described', () => {
		const { flows } = (
			document as unknown as {
				components: {
					securitySchemes: {
						oauth: { flows: Record<string, { tokenUrl: string; scopes: Record<string, string> }> };
					};
				};
			}
		).components.securitySchemes.oauth;
		expect(flows.authorizationCode).toBeDefined();
		expect(flows.clientCredentials!.tokenUrl).toBe(`${BASE}/auth/oauth/token`);
		expect(Object.keys(flows.clientCredentials!.scopes).sort()).toEqual([...SCOPES].sort());
	});

	it('controls.delete has an optional If-Match', () => {
		const remove = at('delete', '/controls/{id}');
		expect(remove.parameters).toContainEqual(
			expect.objectContaining({ name: 'If-Match', in: 'header', required: false })
		);
		expect(remove.responses).not.toHaveProperty('428');
	});

	it('documents.upload_file takes multipart with a binary file', () => {
		const upload = at('post', '/documents/{documentId}/files');
		expect(Object.keys(upload.requestBody!.content)).toEqual(['multipart/form-data']);
		const schema = upload.requestBody!.content['multipart/form-data']!.schema;
		expect(schema.properties.file).toMatchObject({ type: 'string', format: 'binary' });
		expect(schema.properties).not.toHaveProperty('contentBase64');
		expect(schema.properties).not.toHaveProperty('filename');
		expect(schema.properties).not.toHaveProperty('documentId');
		expect(schema.required).toContain('file');
		expect(schema.required).not.toContain('validFrom');
		expect(schema.required).not.toContain('validUntil');
	});

	it('a GET has no request body', () => {
		for (const binding of REST_BINDINGS.filter((candidate) => candidate.method === 'GET')) {
			expect(at('get', binding.path).requestBody, binding.path).toBeUndefined();
		}
	});

	it('a GET lists its other fields as query parameters, described and typed', () => {
		const headline = document.paths['/insights/headline']!.get!;
		expect(headline.requestBody).toBeUndefined();
		const parameters = headline.parameters as unknown as {
			name: string;
			in: string;
			required: boolean;
			description?: string;
			schema: { type?: string; description?: string };
		}[];
		expect(parameters.map((parameter) => parameter.name)).toEqual([
			'window',
			'from',
			'to',
			'timezone',
			'company',
			'documentId',
			'tier',
			'label',
			'compare'
		]);
		expect(parameters.every((parameter) => parameter.in === 'query')).toBe(true);
		expect(parameters.every((parameter) => !parameter.required)).toBe(true);
		const window = parameters.find((parameter) => parameter.name === 'window')!;
		expect(window.schema.type).toBe('integer');
		expect(window.description).toContain('rolling');
		expect(window.schema.description).toBeUndefined();
	});

	it('answers.list_gaps and answers.get are distinct paths', () => {
		expect(at('get', '/answers/gaps').operationId).toBe('answers.list_gaps');
		expect(at('get', '/answers/{id}').operationId).toBe('answers.get');
	});

	it('a write that waits answers 202 with a Location, and a plain one does not', () => {
		expect(
			at('post', '/agreement-versions/{versionId}/publish').responses['202']!.headers
		).toHaveProperty('Location');
		expect(at('get', '/controls').responses).not.toHaveProperty('202');
		expect(at('get', '/controls/{id}').responses['200']!.headers).toHaveProperty('ETag');
	});

	it('the Problem type enum lists every kind', () => {
		expect(document.components.schemas.Problem.properties.type.enum.sort()).toEqual(
			Object.keys(PROBLEM_STATUS)
				.map((kind) => PROBLEM_BASE + kind)
				.sort()
		);
	});

	it('says to send the ETag as If-Match, and no longer mentions expectedUpdatedAt', () => {
		expect(document.info.description).toContain('If-Match');
		expect(document.info.description).not.toContain('expectedUpdatedAt');
	});
});
