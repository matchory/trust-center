import { eventEndpoint, eventEndpointFilter } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';
import { streamHead } from '../../src/lib/server/audit/stream';
import { parseAllowList } from '../../src/lib/server/egress/destination';

/** The default URL is unroutable on purpose: a test that means to deliver has to say so. */
export async function createEndpoint(
	db: Db,
	patterns: string[] = [],
	overrides: Record<string, unknown> = {}
): Promise<string> {
	const head = await streamHead(db);
	const [row] = await db
		.insert(eventEndpoint)
		.values({
			name: 'n8n',
			url: 'https://hooks.example.test/a',
			format: 'generic',
			cursorXid: head.xid,
			cursorSeq: head.seq,
			...overrides
		})
		.returning({ id: eventEndpoint.id });

	for (const pattern of patterns) {
		await db.insert(eventEndpointFilter).values({ endpointId: row!.id, pattern });
	}
	return row!.id;
}

/**
 * Loopback is always denied, so `lookup` returns an allowed private address. Node skips a custom
 * `lookup` for a literal IP, so the socket still reaches the fixture.
 */
export function deliverOptions(...ports: number[]) {
	return {
		baseUrl: 'https://trust.example.com',
		locale: 'en',
		signingKey: 'k'.repeat(32),
		allow: parseAllowList(ports.map((port) => `127.0.0.1:${port}`).join(',')),
		enabled: true,
		lookup: async () => [{ address: '10.1.2.3', family: 4 }]
	};
}

export { webhookFixture } from './webhook-server';
