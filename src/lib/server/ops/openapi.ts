import { z } from 'zod';
import type { AnyOperation } from './define';
import { OP_ERROR_REASONS } from './errors';
import { OP_ERROR_STATUS } from './http';

const ERROR = { $ref: '#/components/schemas/OpError' };
const REFUSAL = { 'application/json': { schema: { $ref: '#/components/schemas/Refusal' } } };

/**
 * The JSON API's OpenAPI 3.1 document, generated from the registry (operations
 * spec §Transports), so it cannot describe an operation the route does not
 * serve or miss one it does. An operation an agent may never call is left
 * out, as MCP leaves it out of the tool list; the role it needs is named, as
 * the tool list filters by it.
 */
export function openApiDocument(baseUrl: string, operations: AnyOperation[]) {
	const statuses = [...new Set(Object.values(OP_ERROR_STATUS))].sort();
	const paths: Record<string, unknown> = {};
	for (const op of operations) {
		if (op.agent === 'never') continue;
		paths[`/${op.name}`] = {
			post: {
				operationId: op.name.replace('.', '_'),
				summary: op.title,
				description: op.summary,
				'x-required-role': op.role,
				requestBody: {
					// The route reads an empty body as `{}`, so one an operation
					// accepts as `{}` need not be sent at all.
					required: !op.input.safeParse({}).success,
					content: { 'application/json': { schema: z.toJSONSchema(op.input, { io: 'input' }) } }
				},
				responses: {
					'200': {
						description: 'Done.',
						content: {
							'application/json': { schema: z.toJSONSchema(op.output, { io: 'output' }) }
						}
					},
					...Object.fromEntries(
						statuses.map((status) => [
							String(status),
							{
								description: Object.entries(OP_ERROR_STATUS)
									.filter(([, value]) => value === status)
									.map(([code]) => code)
									.join(', '),
								content: { 'application/json': { schema: ERROR } }
							}
						])
					),
					// The route's own refusals, ahead of the operation. A method other
					// than POST answers 405, but that is another operation on the path.
					'401': {
						description:
							'No token, or not one this API accepts: expired, its connection ended, ' +
							'issued for another resource, or its person disabled. WWW-Authenticate ' +
							'names the protected-resource metadata.',
						headers: { 'WWW-Authenticate': { schema: { type: 'string' } } },
						content: REFUSAL
					},
					'413': { description: 'The body is larger than this server accepts.', content: REFUSAL },
					'415': { description: 'The body is not application/json.', content: REFUSAL },
					'429': {
						description: 'Past the per-minute allowance for this connection.',
						headers: { 'Retry-After': { schema: { type: 'integer' } } },
						content: REFUSAL
					}
				}
			}
		};
	}

	return {
		openapi: '3.1.0',
		info: {
			title: 'Trust Center JSON API',
			version: '2',
			description:
				'Every call acts as the person who connected the client, with the role they ' +
				'connected it with, or their current one if it is lower. ' +
				'Publishing or withdrawing anything answers 202 confirmation_required and waits ' +
				'for that person to confirm it in the console. Updates need the updatedAt last ' +
				'read, as expectedUpdatedAt.'
		},
		servers: [{ url: `${baseUrl}/api/v2` }],
		security: [{ oauth: [] }],
		paths,
		components: {
			securitySchemes: {
				oauth: {
					type: 'oauth2',
					description:
						'Authorization code with PKCE (S256), for a public client. The authorization ' +
						`request must carry exactly one \`resource\`, \`${baseUrl}/api/v2\`; a token ` +
						'for this API opens nothing else. `client_id` is the https URL of the ' +
						"client's Client ID Metadata Document, which this server fetches: there is " +
						'no client registration and no client secret.',
					flows: {
						authorizationCode: {
							authorizationUrl: `${baseUrl}/oauth/authorize`,
							tokenUrl: `${baseUrl}/oauth/token`,
							refreshUrl: `${baseUrl}/oauth/token`,
							scopes: {}
						}
					}
				}
			},
			schemas: {
				// The route's own refusals, which are not an operation's.
				Refusal: {
					type: 'object',
					required: ['error'],
					properties: { error: { type: 'string' }, detail: { type: 'string' } }
				},
				OpError: {
					type: 'object',
					required: ['code'],
					properties: {
						code: { type: 'string', enum: Object.keys(OP_ERROR_STATUS) },
						field: { type: 'string' },
						locale: { type: 'string' },
						detail: { type: 'string' },
						reason: { type: 'string', enum: [...OP_ERROR_REASONS] },
						pendingActionId: { type: 'string', format: 'uuid' }
					}
				}
			}
		}
	};
}
