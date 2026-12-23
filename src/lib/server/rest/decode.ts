import { z } from 'zod';
import { mcpMaxBodyBytes } from '../mcp/limits';
import { OpError } from '../ops/errors';
import type { AnyOperation } from '../ops/define';
import { pathParams, type RestBinding } from './bindings';
import { opProblem, routeProblem, type Problem } from './problem';

type Refusal = { problem: { status: number; body: Problem } };

const invalid = (field: string, detail: string): Refusal => ({
	problem: opProblem(new OpError('invalid', { field, detail }))
});

export function etagOf(output: unknown): string | null {
	if (typeof output !== 'object' || output === null || Array.isArray(output)) return null;
	const { updatedAt } = output as { updatedAt?: unknown };
	return typeof updatedAt === 'string' ? `"${updatedAt}"` : null;
}

// One strong tag only: `*`, a list or a weak tag names no version this API issued.
const IF_MATCH = /^"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)"$/;

export function parseIfMatch(header: string): string | null {
	const value = IF_MATCH.exec(header.trim())?.[1];
	return value !== undefined && !Number.isNaN(Date.parse(value)) ? value : null;
}

export interface InputShape {
	properties: Record<string, JsonSchema>;
	requiredFields: string[];
	present: boolean;
	required: boolean;
	nullable: Set<string>;
}
const shapes = new WeakMap<AnyOperation, InputShape>();

type JsonSchema = { type?: string | string[]; anyOf?: JsonSchema[]; oneOf?: JsonSchema[] };

const admitsNull = (schema: JsonSchema): boolean =>
	schema.type === 'null' ||
	(Array.isArray(schema.type) && schema.type.includes('null')) ||
	(schema.anyOf ?? schema.oneOf ?? []).some(admitsNull);

export function shapeOf(op: AnyOperation): InputShape {
	let known = shapes.get(op);
	if (!known) {
		const schema = z.toJSONSchema(op.input, { io: 'input', unrepresentable: 'any' }) as {
			properties?: Record<string, JsonSchema>;
			required?: string[];
		};
		const properties = schema.properties ?? {};
		const requiredFields = schema.required ?? [];
		known = {
			properties,
			requiredFields,
			present: 'expectedUpdatedAt' in properties,
			required: requiredFields.includes('expectedUpdatedAt'),
			nullable: new Set(
				Object.entries(properties)
					.filter(([, property]) => admitsNull(property))
					.map(([name]) => name)
			)
		};
		shapes.set(op, known);
	}
	return known;
}

export function sourcedFields(binding: RestBinding): Set<string> {
	const sourced = new Set(['expectedUpdatedAt', ...pathParams(binding.path)]);
	if (binding.upload) {
		sourced.add(binding.upload.content);
		sourced.add(binding.upload.filename);
	}
	return sourced;
}

/** A query string holds text only; what does not read as the field's type is left for the schema to refuse. */
function fromQuery(value: string, schema: JsonSchema | undefined): unknown {
	const types = [schema?.type ?? []].flat();
	if (types.includes('integer') || types.includes('number')) {
		const number = Number(value);
		return value.trim() !== '' && Number.isFinite(number) ? number : value;
	}
	if (types.includes('boolean')) return value === 'true' ? true : value === 'false' ? false : value;
	return value;
}

/** Counts the bytes read as well: Content-Length can be missing or lie. */
async function readBounded(request: Request, limit: number): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > limit) return null;
	if (!request.body) return new Uint8Array();

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/**
 * A body key naming the row or the version is refused, or it could override the path or `If-Match`.
 * A GET takes its other fields from the query string.
 */
export async function decodeRequest(
	request: Request,
	match: { binding: RestBinding; params: Record<string, string> },
	op: AnyOperation,
	maxUploadBytes: number
): Promise<{ input: Record<string, unknown> } | Refusal> {
	const { binding, params } = match;
	const sourced = sourcedFields(binding);

	let body: Record<string, unknown> = {};
	if (binding.method !== 'GET') {
		const bytes = await readBounded(request, mcpMaxBodyBytes(maxUploadBytes));
		if (bytes === null) return { problem: routeProblem('payload-too-large') };

		const contentType = request.headers.get('content-type');
		const mediaType = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
		if (bytes.byteLength > 0) {
			const wanted = binding.upload ? 'multipart/form-data' : 'application/json';
			if (mediaType !== wanted) {
				return { problem: routeProblem('unsupported-media-type', `send ${wanted}`) };
			}
		}

		if (binding.upload) {
			if (bytes.byteLength === 0) return invalid(binding.upload.part, 'a file part is required');
			let form: FormData;
			try {
				form = await new Response(bytes as BodyInit, {
					headers: { 'content-type': contentType! }
				}).formData();
			} catch {
				return { problem: routeProblem('malformed-body', 'the body is not multipart/form-data') };
			}
			const file = form.get(binding.upload.part);
			if (typeof file === 'string' || file === null) {
				return invalid(binding.upload.part, 'a file part is required');
			}
			for (const [key, value] of form.entries()) {
				if (key === binding.upload.part || typeof value !== 'string') continue;
				if (sourced.has(key)) return invalid(key, 'is not taken from the body');
				body[key] = value;
			}
			// A text part cannot carry null, so a missing one means null.
			for (const name of shapeOf(op).nullable) {
				if (!(name in body) && !sourced.has(name)) body[name] = null;
			}
			body[binding.upload.content] = Buffer.from(await file.arrayBuffer()).toString('base64');
			body[binding.upload.filename] = file.name;
		} else if (bytes.byteLength > 0) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(new TextDecoder().decode(bytes));
			} catch {
				return { problem: routeProblem('malformed-body', 'the body is not JSON') };
			}
			if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
				return { problem: routeProblem('malformed-body', 'the body must be a JSON object') };
			}
			body = parsed as Record<string, unknown>;
			for (const key of sourced) {
				if (key in body) {
					return invalid(
						key,
						key === 'expectedUpdatedAt' ? 'send the version in If-Match' : 'is named by the path'
					);
				}
			}
		}
	}

	if (binding.method === 'GET') {
		const { properties } = shapeOf(op);
		for (const [key, value] of new URL(request.url).searchParams) {
			if (sourced.has(key)) return invalid(key, 'is named by the path');
			if (key in body) return invalid(key, 'is given more than once');
			body[key] = fromQuery(value, properties[key]);
		}
	}

	const input: Record<string, unknown> = { ...body, ...params };

	const version = binding.method === 'GET' ? null : shapeOf(op);
	if (version?.present) {
		const header = request.headers.get('if-match');
		if (header !== null) {
			const parsed = parseIfMatch(header);
			if (parsed === null) {
				return invalid('If-Match', 'send exactly one strong tag holding the version, as read');
			}
			input.expectedUpdatedAt = parsed;
		} else if (version.required) {
			return { problem: routeProblem('precondition-required', 'send the version in If-Match') };
		}
	}
	return { input };
}
