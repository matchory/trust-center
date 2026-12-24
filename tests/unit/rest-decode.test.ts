import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mcpMaxBodyBytes } from '../../src/lib/server/mcp/limits';
import type { AnyOperation } from '../../src/lib/server/ops/define';
import { REST_BINDINGS, type RestBinding } from '../../src/lib/server/rest/bindings';
import { decodeRequest, etagOf, parseIfMatch } from '../../src/lib/server/rest/decode';
import { PROBLEM_BASE } from '../../src/lib/server/rest/problem';

const VERSION = '2026-12-14T10:00:00.000Z';
const MAX = 1024 * 1024;

const op = (input: z.ZodType) => ({ input }) as unknown as AnyOperation;
const read = op(z.object({ id: z.string() }));
const update = op(z.object({ id: z.string(), name: z.string(), expectedUpdatedAt: z.string() }));
const remove = op(z.object({ id: z.string(), expectedUpdatedAt: z.string().optional() }));
const upload = op(z.object({ documentId: z.string(), contentBase64: z.string() }));

const binding = (operation: string) => REST_BINDINGS.find((b) => b.operation === operation)!;
const get: RestBinding = binding('controls.get');
const put: RestBinding = binding('controls.update');
const del: RestBinding = binding('controls.delete');
const up: RestBinding = binding('documents.upload_file');

const call = (
	b: RestBinding,
	params: Record<string, string>,
	o: AnyOperation,
	init: RequestInit = {}
) =>
	decodeRequest(
		new Request('http://x.test/api/v2/x', { method: b.method, ...init }),
		{ binding: b, params },
		o,
		MAX
	);

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
	body: JSON.stringify(body),
	headers: { 'content-type': 'application/json', ...headers }
});

describe('decodeRequest', () => {
	it('GET reads path parameters only', async () => {
		const result = await call(get, { id: 'A' }, read, {
			headers: { 'content-type': 'text/plain', 'if-match': '*' }
		});
		expect(result).toEqual({ input: { id: 'A' } });
	});

	it('GET reads its other fields from the query string, as the type the schema names', async () => {
		const counted = op(
			z.object({
				window: z.number().int().optional(),
				compare: z.boolean().default(false),
				timezone: z.string().default('UTC')
			})
		);
		const query = (search: string) =>
			decodeRequest(
				new Request(`http://x.test/api/v2/insights/headline${search}`),
				{ binding: binding('insights.headline'), params: {} },
				counted,
				MAX
			);

		expect(await query('?window=7&compare=true&timezone=Europe%2FBerlin')).toEqual({
			input: { window: 7, compare: true, timezone: 'Europe/Berlin' }
		});
		// Left as text, which the schema then refuses with the field's name.
		expect(await query('?window=seven&compare=yes')).toEqual({
			input: { window: 'seven', compare: 'yes' }
		});
		expect(await query('?window=7&window=30')).toMatchObject({
			problem: { body: { field: 'window' } }
		});
	});

	it('GET refuses a query field the path names', async () => {
		const result = await decodeRequest(
			new Request('http://x.test/api/v2/controls/A?id=B'),
			{ binding: get, params: { id: 'A' } },
			read,
			MAX
		);
		expect(result).toMatchObject({ problem: { body: { field: 'id' } } });
	});

	it('a JSON body merges with path parameters; an empty body is {}', async () => {
		expect(
			await call(put, { id: 'A' }, update, json({ name: 'n' }, { 'if-match': `"${VERSION}"` }))
		).toEqual({ input: { id: 'A', name: 'n', expectedUpdatedAt: VERSION } });
		expect(await call(del, { id: 'A' }, remove)).toEqual({ input: { id: 'A' } });
	});

	it('a body naming a path parameter is 422', async () => {
		const result = await call(put, { id: 'A' }, update, json({ id: 'B' }));
		expect(result).toMatchObject({
			problem: {
				status: 422,
				body: { type: PROBLEM_BASE + 'invalid', code: 'invalid', field: 'id' }
			}
		});
	});

	it('a body carrying expectedUpdatedAt is 422', async () => {
		const result = await call(put, { id: 'A' }, update, json({ expectedUpdatedAt: VERSION }));
		expect(result).toMatchObject({
			problem: { status: 422, body: { code: 'invalid', field: 'expectedUpdatedAt' } }
		});
	});

	it('a missing If-Match is 428 when required, absent when optional', async () => {
		expect(await call(put, { id: 'A' }, update, json({ name: 'n' }))).toMatchObject({
			problem: { status: 428, body: { type: PROBLEM_BASE + 'precondition-required' } }
		});
		const result = (await call(del, { id: 'A' }, remove)) as { input: object };
		expect('expectedUpdatedAt' in result.input).toBe(false);
	});

	it('If-Match is ignored when the input has no expectedUpdatedAt', async () => {
		const result = await call(del, { id: 'A' }, read, { headers: { 'if-match': '*' } });
		expect(result).toEqual({ input: { id: 'A' } });
	});

	it.each(['*', `W/"${VERSION}"`, `"${VERSION}", "${VERSION}"`, '"not-a-date"', VERSION])(
		'a malformed If-Match %s is 422',
		async (header) => {
			const result = await call(
				put,
				{ id: 'A' },
				update,
				json({ name: 'n' }, { 'if-match': header })
			);
			expect(result).toMatchObject({
				problem: { status: 422, body: { code: 'invalid', field: 'If-Match' } }
			});
		}
	);

	it('a body that is not JSON is 400 malformed-body', async () => {
		const result = await call(put, { id: 'A' }, update, {
			body: '{nope',
			headers: { 'content-type': 'application/json' }
		});
		expect(result).toMatchObject({
			problem: { status: 400, body: { type: PROBLEM_BASE + 'malformed-body' } }
		});
	});

	it('a body type other than application/json is 415; charset is allowed', async () => {
		expect(
			await call(put, { id: 'A' }, update, { body: 'x', headers: { 'content-type': 'text/plain' } })
		).toMatchObject({ problem: { status: 415 } });
		expect(
			await call(put, { id: 'A' }, update, {
				body: '{"name":"n"}',
				headers: { 'content-type': 'application/json; charset=utf-8', 'if-match': `"${VERSION}"` }
			})
		).toHaveProperty('input');
	});

	it('a body over mcpMaxBodyBytes is 413, declared or not', async () => {
		const big = 'x'.repeat(mcpMaxBodyBytes(MAX) + 1);
		const body = JSON.stringify({ name: big });
		const declared = await call(put, { id: 'A' }, update, {
			body,
			headers: { 'content-type': 'application/json' }
		});
		expect(declared).toMatchObject({ problem: { status: 413 } });

		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(body));
				controller.close();
			}
		});
		const undeclared = await decodeRequest(
			new Request('http://x.test/', {
				method: 'PUT',
				body: stream,
				headers: { 'content-type': 'application/json' },
				duplex: 'half'
			} as RequestInit),
			{ binding: put, params: { id: 'A' } },
			update,
			MAX
		);
		expect(undeclared).toMatchObject({ problem: { status: 413 } });
	});
});

describe('the upload binding', () => {
	const form = (build: (data: FormData) => void) => {
		const data = new FormData();
		build(data);
		return { body: data };
	};

	it('a file part gives contentBase64 and filename; text parts are copied', async () => {
		const bytes = new Uint8Array([0, 1, 2, 250, 255]);
		const result = (await call(
			up,
			{ documentId: 'D' },
			upload,
			form((data) => {
				data.set('file', new File([bytes], 'a.pdf'));
				data.set('locale', 'de');
				data.set('validFrom', '2026-01-01');
			})
		)) as { input: Record<string, string> };
		expect(result.input).toEqual({
			documentId: 'D',
			locale: 'de',
			validFrom: '2026-01-01',
			contentBase64: Buffer.from(bytes).toString('base64'),
			filename: 'a.pdf'
		});
		expect(new Uint8Array(Buffer.from(result.input.contentBase64!, 'base64'))).toEqual(bytes);
	});

	// A text part cannot carry null, so leaving it out is how a client says it.
	it('a missing nullable text part is null; a missing required one stays absent', async () => {
		const dated = op(
			z.object({
				documentId: z.string(),
				contentBase64: z.string(),
				filename: z.string(),
				locale: z.string(),
				validFrom: z.iso.date().nullable()
			})
		);
		const result = await call(
			up,
			{ documentId: 'D' },
			dated,
			form((data) => data.set('file', new File([new Uint8Array([1])], 'a.pdf')))
		);
		expect(result).toMatchObject({ input: { validFrom: null } });
		expect((result as { input: Record<string, unknown> }).input).not.toHaveProperty('locale');
	});

	it('an empty nullable text part stays an empty string', async () => {
		const dated = op(z.object({ documentId: z.string(), validFrom: z.iso.date().nullable() }));
		const result = await call(
			up,
			{ documentId: 'D' },
			dated,
			form((data) => {
				data.set('file', new File([new Uint8Array([1])], 'a.pdf'));
				data.set('validFrom', '');
			})
		);
		expect(result).toMatchObject({ input: { validFrom: '' } });
	});

	it('a JSON body is 415', async () => {
		expect(await call(up, { documentId: 'D' }, upload, json({ a: 1 }))).toMatchObject({
			problem: { status: 415 }
		});
	});

	it('a missing file part is 422 with field file', async () => {
		const result = await call(
			up,
			{ documentId: 'D' },
			upload,
			form((data) => data.set('locale', 'de'))
		);
		expect(result).toMatchObject({ problem: { status: 422, body: { field: 'file' } } });
		expect(await call(up, { documentId: 'D' }, upload)).toMatchObject({
			problem: { status: 422, body: { field: 'file' } }
		});
	});

	it('a text part naming a sourced field is 422', async () => {
		const result = await call(
			up,
			{ documentId: 'D' },
			upload,
			form((data) => {
				data.set('file', new File(['x'], 'a.pdf'));
				data.set('documentId', 'E');
			})
		);
		expect(result).toMatchObject({ problem: { status: 422, body: { field: 'documentId' } } });
	});
});

describe('entity tags', () => {
	it('etagOf quotes an object updatedAt, else null', () => {
		expect(etagOf({ updatedAt: VERSION })).toBe(`"${VERSION}"`);
		expect(etagOf([{ updatedAt: VERSION }])).toBeNull();
		expect(etagOf({ name: 'x' })).toBeNull();
		expect(etagOf(null)).toBeNull();
	});

	it('parseIfMatch round-trips etagOf', () => {
		expect(parseIfMatch(etagOf({ updatedAt: VERSION })!)).toBe(VERSION);
		expect(parseIfMatch('"2026-13-45T99:00:00.000Z"')).toBeNull();
	});
});
