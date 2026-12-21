import { describe, expect, it, vi } from 'vitest';

/**
 * The sitemap lists the subscribe page only where it can subscribe anybody:
 * without a mail server it only says mail is unavailable (the portal's own
 * links to it are guarded by `mailOff` for the same reason).
 */
const config = vi.hoisted(() => ({ smtpUrl: null as string | null }));

vi.mock('#lib/server/config/index.ts', () => ({
	getConfig: () => ({
		baseUrl: 'https://trust.example.com',
		locales: ['de', 'en'],
		defaultLocale: 'de',
		mail: { smtpUrl: config.smtpUrl }
	})
}));
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => ({}) }));
vi.mock('#lib/server/content/presence.ts', () => ({ presentSections: async () => new Set() }));

async function sitemap() {
	const { GET } = await import('../../src/routes/sitemap.xml/+server');
	const response = await GET({ setHeaders: () => {} } as never);
	return response.text();
}

describe('sitemap.xml', () => {
	it('lists the subscribe page only with a mail server', async () => {
		config.smtpUrl = null;
		const without = await sitemap();
		expect(without).toContain('https://trust.example.com/de/request');
		expect(without).not.toContain('/subscribe');

		config.smtpUrl = 'smtp://mail.example';
		expect(await sitemap()).toContain('https://trust.example.com/de/subscribe');
	});
});
