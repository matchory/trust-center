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

/** `"<updatedAt>"`: the version `lockCurrent` compares, as a strong entity tag. */
export function etagOf(output: unknown): string | null {
	if (typeof output !== 'object' || output === null || Array.isArray(output)) return null;
	const { updatedAt } = output as { updatedAt?: unknown };
	return typeof updatedAt === 'string' ? `"${updatedAt}"` : null;
}

// Exactly one strong tag, and its content an ISO date-time: `*`, a list or a
// weak tag names no version this API ever issued, so none is guessed at.
const IF_MATCH = /^"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)"$/;

export function parseIfMatch(header: string): string | null {
	const value = IF_MATCH.exec(header.trim())?.[1];
	return value !== undefined && !Number.isNaN(Date.parse(value)) ? value : null;
}

// An operation's input as JSON Schema, with whether it has `expectedUpdatedAt`,
// whether it requires it, and which of its fields accept null. Read off the
// input schema once, and shared with the OpenAPI document, so what the
// document promises and what this decoder accepts cannot drift apart.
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

/**
 * The input fields a request does not carry in its body: the path names the
 * row, the version travels in `If-Match`, and an upload's bytes and filename
 * are its file part.
 */
export function sourcedFields(binding: RestBinding): Set<string> {
	const sourced = new Set(['expectedUpdatedAt', ...pathParams(binding.path)]);
	if (binding.upload) {
		sourced.add(binding.upload.content);
		sourced.add(binding.upload.filename);
	}
	return sourced;
}

/**
 * The body's bytes, read under the limit. Content-Length is only a hint that
 * refuses early: a missing or lying one must not let a larger body through, so
 * the bytes actually read are counted too.
 */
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
 * Turns a request and its matched binding into the operation's input, or the
 * problem that refuses it. The path names the row and `If-Match` carries the
 * version, so a body key that says either is refused rather than let override
 * them: a body must not point a write at another row or slip past the 428.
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
	// A GET is never given a body to read.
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
			// A text part cannot carry null, so leaving one out is how a client
			// says it, as a JSON body would send `null`. An empty part is a value
			// like any other, and a field that does not accept null stays absent
			// for the operation's own validation to name.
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
