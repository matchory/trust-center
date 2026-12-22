import { MAX_PAGE_SIZE, scimResponse } from '#lib/server/scim/protocol.ts';
import { scim } from '#lib/server/scim/route.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) =>
	scim(event, async () =>
		scimResponse({
			schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
			patch: { supported: true },
			bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
			filter: { supported: true, maxResults: MAX_PAGE_SIZE },
			changePassword: { supported: false },
			sort: { supported: false },
			etag: { supported: false },
			authenticationSchemes: [
				{
					type: 'oauthbearertoken',
					name: 'Bearer token',
					description: 'The SCIM secret created on the console’s sign-in settings page.'
				}
			]
		})
	);
