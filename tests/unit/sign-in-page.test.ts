import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({
	scim: { enabled: false },
	baseUrl: 'https://trust.example.com',
	oidc: {
		issuer: 'https://idp.example.com',
		clientId: 'trust-center',
		clientSecret: 'a-secret-that-must-not-leave-the-server',
		groupsClaim: 'groups',
		usernameClaim: 'preferred_username',
		scopes: 'openid email profile',
		adminGroup: 'admins',
		approverGroup: undefined as string | undefined,
		contributorGroup: undefined as string | undefined
	}
}));
const createScimSecret = vi.hoisted(() => vi.fn());
const revokeScimSecret = vi.hoisted(() => vi.fn());
const endColleagueAccess = vi.hoisted(() => vi.fn(async () => true));
const listScimSecrets = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));

vi.mock('../../src/lib/server/config/index.ts', () => ({ getConfig: () => config }));
vi.mock('../../src/lib/server/db/instance.ts', () => ({ getDb: () => ({}) }));
vi.mock('../../src/lib/server/scim/secret.ts', () => ({
	createScimSecret,
	listScimSecrets,
	revokeScimSecret
}));

vi.mock('../../src/lib/server/auth/signed-in.ts', () => ({
	endColleagueAccess,
	listSignedIn: async () => []
}));

vi.mock('../../src/lib/server/scim/roles', () => ({ scimDecides: async () => false }));

const { actions, load } =
	await import('../../src/routes/(admin)/admin/settings/sign-in/+page.server');

const locals = { staff: { id: 'staff-1', role: 'admin' } } as App.Locals;

beforeEach(() => {
	createScimSecret.mockReset().mockResolvedValue({ secret: 'tcsc_x' });
	listScimSecrets.mockClear();
});

describe('the sign-in page', () => {
	it('refuses a crafted createSecret while SCIM is off, creating nothing', async () => {
		config.scim.enabled = false;

		await expect(actions.createSecret!({ locals } as never)).rejects.toMatchObject({ status: 404 });
		expect(createScimSecret).not.toHaveBeenCalled();
	});

	it('creates a secret while SCIM is on', async () => {
		config.scim.enabled = true;

		await expect(actions.createSecret!({ locals } as never)).resolves.toEqual({
			secret: 'tcsc_x'
		});
	});

	it('hands the page no endpoint and only the live secrets while SCIM is off', async () => {
		config.scim.enabled = false;
		const live = { id: 'live', createdAt: new Date(0), revokedAt: null, lastUsedAt: null };
		const revoked = { ...live, id: 'revoked', revokedAt: new Date(1) };
		listScimSecrets.mockResolvedValueOnce([live, revoked]);

		const data = (await load({ locals } as never)) as Record<string, unknown>;

		expect(data.scimUrl).toBeNull();
		expect(data.secrets).toEqual([live]);
	});

	it('revokes a secret while SCIM is off', async () => {
		config.scim.enabled = false;
		revokeScimSecret.mockResolvedValue(true);
		const id = '7d9f3c0e-5b1a-4c52-9f0e-2f6f0a3f1b11';
		const request = new Request('https://trust.example.com/', {
			method: 'POST',
			body: new URLSearchParams({ id })
		});

		await expect(actions.revokeSecret!({ locals, request } as never)).resolves.toEqual({
			revoked: true
		});
		expect(revokeScimSecret).toHaveBeenCalledWith({}, { id, staffId: 'staff-1' });
	});

	it.each([
		['7d9f3c0e-5b1a-4c52-9f0e-2f6f0a3f1b11', 'their own', 0],
		['7d9f3c0e-5b1a-4c52-9f0e-2f6f0a3f1b12', 'a colleague’s', 1],
		['nobody', 'no', 0]
	])('with the id %s ends %s access', async (id, _whose, calls) => {
		endColleagueAccess.mockClear();
		const own = { staff: { id: '7d9f3c0e-5b1a-4c52-9f0e-2f6f0a3f1b11', role: 'admin' } };
		const request = new Request('https://trust.example.com/', {
			method: 'POST',
			body: new URLSearchParams({ id })
		});

		const result = await actions.endAccess!({
			locals: own,
			request,
			getClientAddress: () => '203.0.113.4'
		} as never);

		expect(endColleagueAccess).toHaveBeenCalledTimes(calls);
		expect(result).toMatchObject(calls === 1 ? { ended: true } : { status: 400 });
	});

	it('never puts the client secret in what it hands the page', async () => {
		config.scim.enabled = true;

		const data = await load({ locals } as never);

		expect(JSON.stringify(data)).not.toContain(config.oidc.clientSecret);
		expect(data).toMatchObject({
			idp: {
				redirectUri: 'https://trust.example.com/auth/sso/callback',
				approverGroup: null,
				contributorGroup: null
			}
		});
	});
});
