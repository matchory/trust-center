import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';

const egressEnabled = vi.fn(() => false);

vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		baseUrl: 'https://trust.example.com',
		defaultLocale: 'de',
		egress: { enabled: egressEnabled(), signingKey: 'k'.repeat(32), allow: [], channels: {} }
	})
}));

const fanOut = vi.fn(async () => ({ enqueued: 0, paused: [] as string[] }));
const claimDeliveries = vi.fn(async () => []);
const deliverClaimed = vi.fn(async () => ({ delivered: 0, failed: 0, skipped: 0 }));
const checkSigningKeyCanary = vi.fn(async () => 'ok' as const);

vi.mock('../../src/lib/server/egress/fanout', () => ({
	fanOut: () => fanOut()
}));

const activityIdsFit = vi.fn(async () => true);
vi.mock('../../src/lib/server/audit/stream', async (original) => ({
	...(await original<typeof import('../../src/lib/server/audit/stream')>()),
	activityIdsFit: () => activityIdsFit()
}));

vi.mock('../../src/lib/server/egress/deliver', () => ({
	claimDeliveries: () => claimDeliveries(),
	deliverClaimed: () => deliverClaimed()
}));

const claimMessages = vi.fn(async () => []);
const redrawMessages = vi.fn(async () => {});
vi.mock('../../src/lib/server/egress/messages', () => ({
	claimMessages: () => claimMessages(),
	redrawMessages: () => redrawMessages()
}));

vi.mock('../../src/lib/server/egress/canary', () => ({
	checkSigningKeyCanary: () => checkSigningKeyCanary()
}));

const db = { transaction: async (fn: (tx: Db) => unknown) => fn({} as Db) } as unknown as Db;

const { runEgressClaim, runEgressDeliveries } = await import('../../src/lib/server/egress');

beforeEach(() => {
	vi.clearAllMocks();
});

describe('the egress kill switch', () => {
	it('fans out nothing, claims nothing and checks no canary when egress is off', async () => {
		egressEnabled.mockReturnValue(false);

		await runEgressClaim(db);
		await runEgressDeliveries(db);

		expect(fanOut).not.toHaveBeenCalled();
		expect(claimDeliveries).not.toHaveBeenCalled();
		expect(deliverClaimed).not.toHaveBeenCalled();
		expect(claimMessages).not.toHaveBeenCalled();
		expect(redrawMessages).not.toHaveBeenCalled();
		expect(checkSigningKeyCanary).not.toHaveBeenCalled();
	});

	it('fans out and claims when egress is on', async () => {
		egressEnabled.mockReturnValue(true);

		await runEgressClaim(db);
		await runEgressDeliveries(db);

		expect(fanOut).toHaveBeenCalled();
		expect(claimDeliveries).toHaveBeenCalled();
		expect(redrawMessages).toHaveBeenCalled();
		expect(checkSigningKeyCanary).toHaveBeenCalled();
	});

	it('queues nothing new but still claims what is queued while the ids do not fit', async () => {
		egressEnabled.mockReturnValue(true);
		activityIdsFit.mockResolvedValueOnce(false);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

		await runEgressClaim(db);

		expect(fanOut).not.toHaveBeenCalled();
		expect(claimDeliveries).toHaveBeenCalled();
		expect(logged.mock.calls[0]![0]).toContain('tools/rebuild-activity-ids.js');
		logged.mockRestore();
	});
});
