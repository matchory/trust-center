import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';
import type { StorageAdapter } from '../../src/lib/server/storage';

/**
 * A deployment with no `SMTP_URL` queues mail and never drains it. That is a
 * documented, supported configuration (`config/parse.ts`'s note on the
 * variable, and `docs/self-hosting.md`), and it is what `pnpm build`, the unit
 * suite and the integration suite all run as — so it is exactly the sort of
 * property a later change silently turns into a crash-loop: the drain job
 * ticks every fifteen seconds, and an unswallowed throw there is four failures
 * a minute for the lifetime of the deployment.
 *
 * Mocked collaborators rather than a database, on the same reasoning as
 * `auditsink-switch.test.ts`: the property under test is which calls are NOT
 * made, and proving an absence means controlling every collaborator. The mail
 * adapter itself is deliberately NOT mocked — the real `getMailer()` is what
 * must throw, and the real `MailNotConfigured` is what the job must recognise.
 */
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

// The drain reads the organisation name to sign each mail; with no database
// behind the mock, the branding read is the collaborator that answers it.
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
 * A fresh module graph per test, because `getMailer()` memoises its adapter:
 * without this the second test in the file would be answered by whatever the
 * first one cached, and the file would pass or fail on its own declaration
 * order. Both modules come from the same graph so `instanceof` still holds
 * across the boundary the job's `catch` relies on.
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
	// Its own budget: the first `load` in the file is the cold import of the
	// mail and jobs graphs through Vite's module runner, and it took 2.2 to 4.7s
	// with other suites running beside it. The later cases reuse the transform
	// cache and take tens of milliseconds, so only this one needs the allowance.
	it('refuses to build an adapter, with a named error', { timeout: 20_000 }, async () => {
		const { mail } = await load(undefined);

		expect(() => mail.getMailer()).toThrowError(mail.MailNotConfigured);
		// The name is load-bearing: it is what an operator reading a log sees, and
		// it is why this is distinguishable from a transport failure.
		expect(() => mail.getMailer()).toThrowError(/SMTP_URL is not set/);
	});

	it('leaves the drain job a no-op instead of failing every tick', async () => {
		const { jobs } = await load(undefined);

		await expect(jobs.drainMailQueue({} as Db)).resolves.toBeUndefined();
		// Nothing is claimed, so nothing is marked sent, failed or attempted: the
		// queue is untouched and every row is still deliverable once an operator
		// configures a mail server.
		expect(drainOutbox).not.toHaveBeenCalled();
	});
});

describe('mail with SMTP_URL set', () => {
	it('builds one adapter and reuses it', async () => {
		const { mail } = await load('smtp://mail.test.invalid:25');

		// Memoised like getConfig() and getDb(): a transport per drained row would
		// mean a connection per row.
		expect(mail.getMailer()).toBe(mail.getMailer());
	});

	it('lets a real drain failure through rather than swallowing it too', async () => {
		// The narrowness of the catch is the point. An SMTP outage, a missing
		// stored object, a database error — all of those must still surface to the
		// job runner, or a deployment that is genuinely failing to deliver mail
		// looks exactly like one that was never configured to.
		const { jobs } = await load('smtp://mail.test.invalid:25');
		drainOutbox.mockRejectedValueOnce(new Error('smtp is down'));

		await expect(jobs.drainMailQueue({} as Db)).rejects.toThrow('smtp is down');
	});
});
