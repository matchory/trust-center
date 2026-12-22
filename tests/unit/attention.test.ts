import { describe, expect, it } from 'vitest';
import { attentionItems } from '../../src/lib/server/admin/attention';
import type { BlockedAgreement } from '../../src/lib/server/access/blocked';
import type { ExpiringGrant } from '../../src/lib/server/access/expiry';

/**
 * §8.2's registry, tested without a database: the checks read a snapshot the
 * caller gathered, so what they decide is a pure function of it. This used to
 * be an integration test that seeded a blocked grant to observe an ordering.
 */
const blocked = (slug: string): ReadonlyMap<string, BlockedAgreement[]> =>
	new Map([[`grant-${slug}`, [{ id: `tpl-${slug}`, slug, names: { en: slug }, locales: ['de'] }]]]);

const expiring = (name: string, days: number): ExpiringGrant[] => [
	{
		grantId: `grant-${name}`,
		requesterId: 'r1',
		expiresAt: new Date(Date.now() + days * 86_400_000),
		email: `${name}@acme.example`,
		name,
		locale: 'en'
	}
];

describe('attentionItems', () => {
	it('ranks every danger above every warning', () => {
		// A grant whose agreement will not render is a person stuck on an
		// unavailable page while the acceptance clock runs; one expiring in six
		// days is a diary note. The panel shows the top two, so the order is what
		// decides which two an operator sees.
		const items = attentionItems({
			blocked: blocked('nda'),
			expiring: expiring('A Person', 6),
			backlog: { oldestAt: new Date('2026-09-01T00:00:00Z') },
			mailOff: false,
			pending: []
		});

		expect(items.map((item) => item.severity)).toEqual(['danger', 'danger', 'warn']);
		expect(items.map((item) => item.kind)).toContain('audit-sink-backlog');
	});

	it('says nothing when every check is satisfied', () => {
		// A1's empty state is a sentence rather than a zero, and this is the
		// input that produces it: a healthy deployment, not an empty registry.
		// Asserting `[]` against no checks at all would have been true by
		// construction and could not have failed.
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			mailOff: false,
			pending: []
		});

		expect(items).toEqual([]);
	});

	it('reports one item per blocked agreement, not per grant', () => {
		// Two grants held up by the same agreement are two things to fix for the
		// operator: each names its own grant's row on the grants screen.
		const two: ReadonlyMap<string, BlockedAgreement[]> = new Map([
			['grant-a', [{ id: 'tpl-nda', slug: 'nda', names: { en: 'NDA' }, locales: [] }]],
			['grant-b', [{ id: 'tpl-nda', slug: 'nda', names: { en: 'NDA' }, locales: [] }]]
		]);

		const items = attentionItems({
			blocked: two,
			expiring: [],
			backlog: null,
			mailOff: false,
			pending: []
		});

		expect(items).toHaveLength(2);
		expect(items.every((item) => item.kind === 'blocked-grant')).toBe(true);
	});

	it('says that no mail is sent on a deployment without a mail server', () => {
		// Every requester step is a link by email; without SMTP_URL the queue
		// stays empty and nothing else in the console says why.
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			mailOff: true,
			pending: []
		});

		expect(items).toEqual([{ kind: 'mail-off', severity: 'warn', href: null }]);
	});

	// An agent's request its person has not decided (operations spec §Agent
	// modes): a warning, because nothing runs until somebody confirms it.
	it("lists each of the person's pending agent actions as a warning", () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			mailOff: false,
			pending: [{ id: 'p-1', clientHost: 'claude.ai', description: 'Publish control mfa' }]
		});

		expect(items).toEqual([
			{
				kind: 'agent-pending',
				severity: 'warn',
				clientHost: 'claude.ai',
				description: 'Publish control mfa',
				href: '/admin/agents'
			}
		]);
	});
});
