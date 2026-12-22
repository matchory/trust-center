import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';

/** The mail adapter is not mocked: the real `getMailer()` has to throw what the job recognises. */
let smtpUrl: string | undefined;

vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({ mail: { smtpUrl, from: 'trust-center@test.invalid' } })
}));

vi.mock('../../src/lib/server/db/instance', () => ({
	getDb: () => ({}) as Db
}));

vi.mock('../../src/lib/server/storage', () => ({
	getStorage: () => ({}) as StorageAdapter
}));

vi.mock('../../src/lib/server/content/branding', () => ({
	getBranding: async () => ({ organizationName: 'Trust Center' })
}));
vi.mock('../../src/lib/server/content/documents', async (original) => ({
	...(await original<object>()),
	hasGatedDocuments: async () => true
}));

const drainOutbox = vi.fn(async () => ({ sent: 0, failed: 0 }));

vi.mock('../../src/lib/server/mail/queue', () => ({
	drainOutbox: () => drainOutbox()
}));

/**
 * A fresh module graph per test, since `getMailer()` memoises. Both modules come from one graph, or
 * the job's `instanceof` would fail.
 */
async function load(url: string | undefined) {
	smtpUrl = url;
	drainOutbox.mockClear();
	vi.resetModules();

	return {
		mail: await import('../../src/lib/server/mail'),
		jobs: await import('../../src/lib/server/jobs')
	};
}

describe('mail with no SMTP_URL', () => {
	// The first `load` is a cold import through Vite and takes seconds on a busy machine.
	it('refuses to build an adapter, with a named error', { timeout: 20_000 }, async () => {
		const { mail } = await load(undefined);

		expect(() => mail.getMailer()).toThrowError(mail.MailNotConfigured);
		expect(() => mail.getMailer()).toThrowError(/SMTP_URL is not set/);
	});

	it('leaves the drain job a no-op instead of failing every tick', async () => {
		const { jobs } = await load(undefined);

		await expect(jobs.drainMailQueue({} as Db)).resolves.toBeUndefined();
		expect(drainOutbox).not.toHaveBeenCalled();
	});
});

describe('mail with SMTP_URL set', () => {
	it('builds one adapter and reuses it', async () => {
		const { mail } = await load('smtp://mail.test.invalid:25');

		expect(mail.getMailer()).toBe(mail.getMailer());
	});

	it('lets a real drain failure through rather than swallowing it too', async () => {
		const { jobs } = await load('smtp://mail.test.invalid:25');
		drainOutbox.mockRejectedValueOnce(new Error('smtp is down'));

		await expect(jobs.drainMailQueue({} as Db)).rejects.toThrow('smtp is down');
	});
});
