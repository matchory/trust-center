import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/audit/frequency', () => ({
	eventFrequency: () => Promise.reject(new Error('the chart query failed'))
}));

const unhandled = vi.fn();

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	process.on('unhandledRejection', unhandled);
});

afterAll(() => {
	process.off('unhandledRejection', unhandled);
});

it('loads the log when the chart query fails first', async () => {
	const { load } = await import('../../src/routes/(admin)/admin/audit/+page.server');

	const data = (await load({
		url: new URL('https://trust.example.com/de/admin/audit?action=no.such.action'),
		locals: {
			staff: { id: randomUUID(), email: 'a@fixture.example', name: 'A', role: 'admin' }
		}
	} as never)) as { events: unknown[]; frequency: Promise<unknown> };

	expect(data.events).toEqual([]);
	expect(unhandled).not.toHaveBeenCalled();
	await expect(data.frequency).rejects.toThrow('the chart query failed');
});
