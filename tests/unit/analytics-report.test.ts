import { describe, expect, it } from 'vitest';
import { reportBody } from '../../src/lib/server/analytics/report';

const detail = {
	domain: 'acme.example',
	requesters: [
		{ id: 'r1', name: 'A Person', email: 'a@acme.example', firstSeenAt: new Date('2026-01-02') }
	],
	grants: [{ id: 'g1', grantedAt: new Date('2026-01-03'), expiresAt: null, revokedAt: null }],
	downloads: [{ slug: 'soc2', at: new Date('2026-01-04'), version: 2, attributed: true }]
};

describe('reportBody', () => {
	it('names the company, the people and what they took', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).toContain('acme.example');
		expect(body).toContain('a@acme.example');
		expect(body).toContain('soc2');
	});

	/**
	 * Spec §4.1. Without this sentence a recipient counts rows, finds the
	 * per-person figures do not sum to the total, and concludes the record is
	 * unreliable — when it is behaving exactly as designed.
	 */
	it('states that erasure removes attribution without removing the event', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body.toLowerCase()).toContain('erasure');
		expect(body).toContain('https://trust.example.com');
		expect(body).toContain('2026-02-01');
	});

	// It must not report a count of erased people: that count is itself
	// information about people who asked to be forgotten (spec §4.1).
	it('gives no number for erased requesters', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).not.toMatch(/\d+\s+(erased|purged)/i);
	});

	it('parses as the Markdown subset the PDF engine accepts', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');

		expect(() =>
			parseAgreementBody(reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com'))
		).not.toThrow();
	});
});
