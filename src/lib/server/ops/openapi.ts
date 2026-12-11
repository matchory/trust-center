import { z } from 'zod';
import type { AnyOperation } from './define';
import { OP_ERROR_STATUS } from './http';

const ERROR = { $ref: '#/components/schemas/OpError' };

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
				summary: op.summary,
				'x-required-role': op.role,
				requestBody: {
					required: true,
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
					'401': { description: 'No token, or not one for this API.' },
					'429': { description: 'Past the per-minute allowance for this connection.' }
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
				OpError: {
					type: 'object',
					required: ['code'],
					properties: {
						code: { type: 'string', enum: Object.keys(OP_ERROR_STATUS) },
						field: { type: 'string' },
						locale: { type: 'string' },
						detail: { type: 'string' },
						pendingActionId: { type: 'string', format: 'uuid' }
					}
				}
			}
		}
	};
}
