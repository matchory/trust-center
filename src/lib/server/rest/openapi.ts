import { z } from 'zod';
import { SCOPES, type Scope } from '../../scopes';
import type { AnyOperation } from '../ops/define';
import { OP_ERROR_REASONS } from '../ops/errors';
import { shapeOf, sourcedFields } from './decode';
import { pathParams, REST_BINDINGS, type RestBinding } from './bindings';
import { PROBLEM_BASE, PROBLEM_STATUS, type ProblemKind } from './problem';

const SCOPE_DESCRIPTION: Record<Scope, string> = {
	'content:read': "Read the trust center's content.",
	'content:write': 'Create, change and delete content, without publishing or withdrawing it.',
	'content:publish': 'Publish and withdraw content, and the other changes that wait for a person.'
};

const PROBLEM = {
	'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } }
};

type JsonSchema = {
	properties?: Record<string, Record<string, unknown>>;
	required?: string[];
};

const KINDS = Object.keys(PROBLEM_STATUS) as ProblemKind[];
const BODY_KINDS: ProblemKind[] = ['malformed-body', 'payload-too-large', 'unsupported-media-type'];

// Kinds sharing a status share one response and are all named in its
// description, so a client keys on the problem's `type`, not the number.
function problemResponses(options: { body: boolean; version: 'none' | 'optional' | 'required' }) {
	const responses: Record<string, { description: string; [key: string]: unknown }> = {};
	for (const kind of KINDS) {
		if (kind === 'stale' && options.version === 'none') continue;
		if (kind === 'precondition-required' && options.version !== 'required') continue;
		if (!options.body && BODY_KINDS.includes(kind)) continue;

		const status = String(PROBLEM_STATUS[kind]);
		const known = responses[status];
		if (known) {
			known.description += `, ${kind}`;
			continue;
		}
		responses[status] = {
			description: kind,
			content: PROBLEM,
			...(kind === 'unauthorized' && {
				headers: { 'WWW-Authenticate': { schema: { type: 'string' } } }
			}),
			...(kind === 'rate-limited' && {
				headers: { 'Retry-After': { schema: { type: 'integer' } } }
			}),
			...(kind === 'method-not-allowed' && { headers: { Allow: { schema: { type: 'string' } } } })
		};
	}
	return responses;
}

// The operation's own summary is MCP's text and tells a client to send base64
// in `contentBase64`; over HTTP the bytes are a multipart part, so the binding
// says that instead of repeating a sentence that is false for it.
const UPLOAD_DESCRIPTION =
	'Upload a file to a document as multipart/form-data: the file is the part named file, ' +
	'its filename is taken from that part, and locale, validFrom and validUntil are optional ' +
	'text parts.';

function operationObject(binding: RestBinding, op: AnyOperation) {
	const params = new Set(pathParams(binding.path));
	const shape = shapeOf(op);
	const { properties } = shape;
	const hasVersion = shape.present;
	const versionRequired = shape.required;

	const sourced = sourcedFields(binding);
	const bodyProperties = Object.fromEntries(
		Object.entries(properties).filter(([name]) => !sourced.has(name))
	);
	const bodyRequired = shape.requiredFields.filter(
		(name) =>
			!sourced.has(name) &&
			// A text part cannot carry null, so decode reads a missing one as null.
			!(binding.upload && shape.nullable.has(name))
	);

	const parameters: unknown[] = [...params].map((name) => ({
		name,
		in: 'path',
		required: true,
		schema: properties[name] ?? { type: 'string' }
	}));
	if (hasVersion) {
		parameters.push({
			name: 'If-Match',
			in: 'header',
			required: versionRequired,
			description: "The row's last ETag, as read: exactly one strong tag.",
			schema: { type: 'string' }
		});
	}

	let requestBody: unknown;
	if (binding.upload) {
		requestBody = {
			required: true,
			content: {
				'multipart/form-data': {
					schema: {
						type: 'object',
						required: [binding.upload.part, ...bodyRequired],
						properties: {
							[binding.upload.part]: { type: 'string', format: 'binary' },
							...bodyProperties
						}
					}
				}
			}
		};
	} else if (binding.method !== 'GET' && Object.keys(bodyProperties).length > 0) {
		requestBody = {
			required: bodyRequired.length > 0,
			content: {
				'application/json': {
					schema: { type: 'object', required: bodyRequired, properties: bodyProperties }
				}
			}
		};
	}

	const output = z.toJSONSchema(op.output, { io: 'output', unrepresentable: 'any' }) as JsonSchema;
	const responses: Record<string, unknown> = {
		'200': {
			description: 'Done.',
			...('updatedAt' in (output.properties ?? {}) && {
				headers: { ETag: { description: 'Send it back as If-Match.', schema: { type: 'string' } } }
			}),
			content: { 'application/json': { schema: output } }
		}
	};
	if (op.agent === 'confirm' || typeof op.agent === 'function' || op.review) {
		responses['202'] = {
			description: 'Waiting for the person to confirm it in the console.',
			headers: { Location: { schema: { type: 'string' } } },
			content: { 'application/json': { schema: { $ref: '#/components/schemas/PendingAccepted' } } }
		};
	}
	Object.assign(
		responses,
		problemResponses({
			body: binding.method !== 'GET',
			version: !hasVersion ? 'none' : versionRequired ? 'required' : 'optional'
		})
	);

	return {
		operationId: op.name,
		summary: op.title,
		description: binding.upload ? UPLOAD_DESCRIPTION : op.summary,
		'x-required-role': op.role,
		// An empty list is an operation no service principal may call (`scope: null`).
		security: [{ oauth: op.scope === null ? [] : [op.scope] }],
		...(op.strongScope !== undefined && { 'x-strong-scope': op.strongScope }),
		...(parameters.length > 0 && { parameters }),
		...(requestBody !== undefined && { requestBody }),
		responses
	};
}

/**
 * The REST API's OpenAPI 3.1 document, generated from the bindings, so it
 * cannot describe a path the route does not serve or miss one it does. One
 * operation per binding; an operation with no binding is not over HTTP.
 */
export function openApiDocument(baseUrl: string, operations: AnyOperation[]) {
	const byName = new Map(operations.map((op) => [op.name, op]));
	const paths: Record<string, Record<string, unknown>> = {};
	for (const binding of REST_BINDINGS) {
		const op = byName.get(binding.operation);
		if (!op) continue;
		(paths[binding.path] ??= {})[binding.method.toLowerCase()] = operationObject(binding, op);
	}

	return {
		openapi: '3.1.0',
		info: {
			title: 'Trust Center REST API',
			version: '2',
			description:
				'Every call acts as the person who connected the client, with the role they ' +
				'connected it with, or their current one if it is lower. ' +
				'Publishing or withdrawing anything answers 202 and waits for that person to ' +
				'confirm it in the console; the Location header names the pending action. ' +
				'A read answers an ETag; send the last one as If-Match on the next write to that row. ' +
				'Failures are application/problem+json.'
		},
		servers: [{ url: `${baseUrl}/api/v2` }],
		security: [{ oauth: [] }],
		paths,
		components: {
			securitySchemes: {
				oauth: {
					type: 'oauth2',
					description:
						"Two ways in. A person's agent uses authorization code with PKCE (S256), as a public client. The authorization " +
						`request must carry exactly one \`resource\`, \`${baseUrl}/api/v2\`; a token ` +
						'for this API opens nothing else. `client_id` is the https URL of the ' +
						"client's Client ID Metadata Document, which this server fetches: there is " +
						'no client registration and no client secret. An integration an operator registered ' +
						'as a service principal uses client credentials instead: it authenticates at the ' +
						`token endpoint with its client secret or a signed assertion, and sends \`resource\` ${baseUrl}/api/v2. ` +
						'Its token lasts fifteen minutes, has no refresh token, and allows only the scopes ' +
						'the operator granted it; a call without one answers 403 and names it.',
					flows: {
						authorizationCode: {
							authorizationUrl: `${baseUrl}/auth/oauth/authorize`,
							tokenUrl: `${baseUrl}/auth/oauth/token`,
							refreshUrl: `${baseUrl}/auth/oauth/token`,
							scopes: {}
						},
						clientCredentials: {
							tokenUrl: `${baseUrl}/auth/oauth/token`,
							scopes: Object.fromEntries(SCOPES.map((scope) => [scope, SCOPE_DESCRIPTION[scope]]))
						}
					}
				}
			},
			schemas: {
				Problem: {
					type: 'object',
					required: ['type', 'title', 'status'],
					properties: {
						type: { type: 'string', enum: KINDS.map((kind) => PROBLEM_BASE + kind) },
						title: { type: 'string' },
						status: { type: 'integer' },
						detail: { type: 'string' },
						code: {
							type: 'string',
							enum: ['not_found', 'forbidden', 'invalid', 'conflict', 'precondition']
						},
						field: { type: 'string' },
						locale: { type: 'string' },
						reason: { type: 'string', enum: [...OP_ERROR_REASONS] },
						scope: { type: 'string', enum: [...SCOPES] }
					}
				},
				PendingAccepted: {
					type: 'object',
					required: ['status', 'pendingActionId'],
					properties: {
						status: { type: 'string', enum: ['waiting'] },
						pendingActionId: { type: 'string', format: 'uuid' }
					}
				}
			}
		}
	};
}
