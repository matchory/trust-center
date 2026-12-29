import { describe, expect, it } from 'vitest';
import { attentionItems } from '../../src/lib/server/admin/attention';
import type { BlockedAgreement } from '../../src/lib/server/access/blocked';
import type { ExpiringGrant } from '../../src/lib/server/access/expiry';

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
		const items = attentionItems({
			blocked: blocked('nda'),
			expiring: expiring('A Person', 6),
			backlog: { oldestAt: new Date('2026-09-01T00:00:00Z') },
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items.map((item) => item.severity)).toEqual(['danger', 'danger', 'warn']);
		expect(items.map((item) => item.kind)).toContain('audit-sink-backlog');
	});

	it('reports that no new events are read', () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: true,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toMatchObject([{ kind: 'events-stopped', severity: 'danger' }]);
	});

	it('says nothing when every check is satisfied', () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toEqual([]);
	});

	it('reports one item per blocked agreement, not per grant', () => {
		const two: ReadonlyMap<string, BlockedAgreement[]> = new Map([
			['grant-a', [{ id: 'tpl-nda', slug: 'nda', names: { en: 'NDA' }, locales: [] }]],
			['grant-b', [{ id: 'tpl-nda', slug: 'nda', names: { en: 'NDA' }, locales: [] }]]
		]);

		const items = attentionItems({
			blocked: two,
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toHaveLength(2);
		expect(items.every((item) => item.kind === 'blocked-grant')).toBe(true);
	});

	it('says that no mail is sent on a deployment without a mail server', () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: true,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toEqual([{ kind: 'mail-off', severity: 'warn', href: null }]);
	});

	it('counts mail that was given up on or keeps failing', () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 2, retrying: 1 },
			pending: []
		});

		expect(items).toEqual([
			{ kind: 'mail-undelivered', severity: 'danger', count: 3, href: '/admin/attention' }
		]);
	});

	it('counts the acceptances whose record is missing', () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 2,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toEqual([
			{ kind: 'records-overdue', severity: 'danger', count: 2, href: '/admin/attention' }
		]);
	});

	it('names each background job whose last run failed', () => {
		const since = new Date('2026-09-01T00:00:00Z');
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [{ name: 'mail:drain', since }],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toEqual([
			{ kind: 'job-failing', severity: 'danger', job: 'mail:drain', since, href: null }
		]);
	});

	it.each([
		['warn', ['due', 'never_reviewed']],
		['danger', ['due', 'stale']]
	] as const)(
		'counts due reviews in one %s item with what expires, each entry once',
		(severity, states) => {
			const items = attentionItems({
				blocked: new Map(),
				expiring: [],
				content: [{ itemId: 'both', validity: 'expiring' }],
				reviews: states.map((freshness, index) => ({
					subjectId: index === 0 ? 'both' : 'other',
					freshness
				})),
				backlog: null,
				eventsStopped: false,
				mailOff: false,
				jobs: [],
				overdueRecords: 0,
				mail: { failed: 0, retrying: 0 },
				pending: []
			});

			expect(items).toEqual([{ kind: 'content', severity, count: 2, href: '/admin/attention' }]);
		}
	);

	it.each([
		['warn', ['expiring', 'expiring']],
		['danger', ['expiring', 'expired']]
	] as const)('counts expiring content in one %s item', (severity, validities) => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			content: validities.map((validity, index) => ({ itemId: `item-${index}`, validity })),
			reviews: [],
			backlog: null,
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
			pending: []
		});

		expect(items).toEqual([{ kind: 'content', severity, count: 2, href: '/admin/attention' }]);
	});

	it("lists each of the person's pending agent actions as a warning", () => {
		const items = attentionItems({
			blocked: new Map(),
			expiring: [],
			backlog: null,
			content: [],
			reviews: [],
			eventsStopped: false,
			mailOff: false,
			jobs: [],
			overdueRecords: 0,
			mail: { failed: 0, retrying: 0 },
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
