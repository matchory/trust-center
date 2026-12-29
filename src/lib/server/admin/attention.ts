import type { PagePath } from '../../page-path';
import type { BlockedAgreement } from '../access/blocked';
import type { ExpiringGrant } from '../access/expiry';
import type { ExpiringItem } from '../content/expiry';
import type { DueReview } from '../content/reviews';
import type { FailingJob } from '../jobs/health';

export type AttentionSeverity = 'danger' | 'warn';

/** Keys and parameters, not rendered strings: `m.*()` here could render in the base locale. */
export type AttentionItem =
	| {
			kind: 'blocked-grant';
			severity: 'danger';
			names: Record<string, string>;
			slug: string;
			href: PagePath;
	  }
	| { kind: 'events-stopped'; severity: 'danger'; href: PagePath }
	| { kind: 'audit-sink-backlog'; severity: 'danger'; oldestAt: Date; href: PagePath }
	| { kind: 'job-failing'; severity: 'danger'; job: string; since: Date; href: null }
	| { kind: 'expiring-grant'; severity: 'warn'; name: string; expiresAt: Date; href: PagePath }
	| { kind: 'content'; severity: AttentionSeverity; count: number; href: PagePath }
	| { kind: 'mail-undelivered'; severity: 'danger'; count: number; href: PagePath }
	| { kind: 'records-overdue'; severity: 'danger'; count: number; href: PagePath }
	| { kind: 'mail-off'; severity: 'warn'; href: null }
	| {
			kind: 'agent-pending';
			severity: 'warn';
			clientHost: string;
			description: string;
			href: PagePath;
	  };

export interface AttentionContext {
	blocked: ReadonlyMap<string, BlockedAgreement[]>;
	expiring: readonly ExpiringGrant[];
	content: readonly Pick<ExpiringItem, 'itemId' | 'validity'>[];
	reviews: readonly Pick<DueReview, 'subjectId' | 'freshness'>[];
	eventsStopped: boolean;
	backlog: { oldestAt: Date } | null;
	mailOff: boolean;
	jobs: readonly FailingJob[];
	overdueRecords: number;
	mail: { failed: number; retrying: number };
	pending: readonly { id: string; clientHost: string; description: string }[];
}

export interface AttentionCheck {
	key: string;
	run(context: AttentionContext): AttentionItem[];
}

export const ATTENTION_CHECKS: AttentionCheck[] = [
	{
		key: 'blocked-grants',
		run: ({ blocked }) =>
			[...blocked.values()].flatMap((agreements) =>
				agreements.map((agreement) => ({
					kind: 'blocked-grant' as const,
					severity: 'danger' as const,
					names: agreement.names,
					slug: agreement.slug,
					href: '/admin/grants'
				}))
			)
	},
	{
		key: 'events-stopped',
		run: ({ eventsStopped }) =>
			eventsStopped
				? [
						{
							kind: 'events-stopped' as const,
							severity: 'danger' as const,
							href: '/admin/settings/integrations'
						}
					]
				: []
	},
	{
		key: 'audit-sink-backlog',
		run: ({ backlog }) =>
			backlog
				? [
						{
							kind: 'audit-sink-backlog' as const,
							severity: 'danger' as const,
							oldestAt: backlog.oldestAt,
							href: '/admin/settings/integrations'
						}
					]
				: []
	},
	{
		key: 'jobs',
		run: ({ jobs }) =>
			jobs.map(({ name, since }) => ({
				kind: 'job-failing' as const,
				severity: 'danger' as const,
				job: name,
				since,
				href: null
			}))
	},
	{
		key: 'content',
		run: ({ content, reviews }) =>
			content.length + reviews.length > 0
				? [
						{
							kind: 'content' as const,
							severity:
								content.some((item) => item.validity === 'expired') ||
								reviews.some((item) => item.freshness === 'stale')
									? 'danger'
									: 'warn',
							count: new Set([
								...content.map((item) => item.itemId),
								...reviews.map((item) => item.subjectId)
							]).size,
							href: '/admin/attention'
						}
					]
				: []
	},
	{
		key: 'mail-undelivered',
		run: ({ mail }) =>
			mail.failed + mail.retrying > 0
				? [
						{
							kind: 'mail-undelivered' as const,
							severity: 'danger' as const,
							count: mail.failed + mail.retrying,
							href: '/admin/attention'
						}
					]
				: []
	},
	{
		key: 'records-overdue',
		run: ({ overdueRecords }) =>
			overdueRecords > 0
				? [
						{
							kind: 'records-overdue' as const,
							severity: 'danger' as const,
							count: overdueRecords,
							href: '/admin/attention'
						}
					]
				: []
	},
	{
		key: 'mail-off',
		run: ({ mailOff }) =>
			mailOff ? [{ kind: 'mail-off' as const, severity: 'warn' as const, href: null }] : []
	},
	{
		key: 'expiring-grants',
		run: ({ expiring }) =>
			expiring.map((grant) => ({
				kind: 'expiring-grant' as const,
				severity: 'warn' as const,
				name: grant.name,
				expiresAt: grant.expiresAt,
				href: '/admin/grants'
			}))
	},
	{
		key: 'agent-pending',
		run: ({ pending }) =>
			pending.map((action) => ({
				kind: 'agent-pending' as const,
				severity: 'warn' as const,
				clientHost: action.clientHost,
				description: action.description,
				href: '/admin/agents'
			}))
	}
];

const RANK: Record<AttentionSeverity, number> = { danger: 0, warn: 1 };

export function attentionItems(context: AttentionContext): AttentionItem[] {
	return ATTENTION_CHECKS.flatMap((check) => check.run(context)).sort(
		(a, b) => RANK[a.severity] - RANK[b.severity]
	);
}
