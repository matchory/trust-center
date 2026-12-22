import { describe, expect, it, vi } from 'vitest';

/**
 * The sitemap lists the subscribe page only where it can subscribe anybody:
 * without a mail server it only says mail is unavailable, and without a topic
 * it only says there is nothing to subscribe to. The request page likewise only
 * while something is requestable.
 */
const config = vi.hoisted(() => ({
	smtpUrl: null as string | null,
	sections: new Set<string>(),
	canRequest: false
}));

vi.mock('#lib/server/config/index.ts', () => ({
	getConfig: () => ({
		baseUrl: 'https://trust.example.com',
		locales: ['de', 'en'],
		defaultLocale: 'de',
		mail: { smtpUrl: config.smtpUrl }
	})
}));
vi.mock('#lib/server/db/instance.ts', () => ({ getDb: () => ({}) }));
vi.mock('#lib/server/content/presence.ts', () => ({
	presentSections: async () => config.sections
}));
vi.mock('#lib/server/access/requests.ts', () => ({
	hasRequestableDocument: async () => config.canRequest
}));
vi.mock('#lib/server/content/certifications.ts', () => ({
	hasPublicCertification: async () => false
}));

async function sitemap() {
	const { GET } = await import('../../src/routes/sitemap.xml/+server');
	const response = await GET({ setHeaders: () => {} } as never);
	return response.text();
}

describe('sitemap.xml', () => {
	it('lists the subscribe page only with a mail server and a topic', async () => {
		config.sections = new Set(['updates']);
		config.smtpUrl = null;
		expect(await sitemap()).not.toContain('/subscribe');

		config.smtpUrl = 'smtp://mail.example';
		expect(await sitemap()).toContain('https://trust.example.com/de/subscribe');

		// Controls alone are no topic: the page would offer nothing.
		config.sections = new Set(['controls']);
		expect(await sitemap()).not.toContain('/subscribe');
	});

	it('lists the request page only while something is requestable', async () => {
		config.canRequest = false;
		expect(await sitemap()).not.toContain('/request');

		config.canRequest = true;
		expect(await sitemap()).toContain('https://trust.example.com/de/request');
	});
});
