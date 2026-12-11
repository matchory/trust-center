import type { BlockedAgreement } from '../access/blocked';
import type { ExpiringGrant } from '../access/expiry';

export type AttentionSeverity = 'danger' | 'warn';

/**
 * What the panel renders, as data rather than as prose.
 *
 * The message is a *key and its parameters*, never a rendered string: a server
 * module calling `m.*()` renders in whatever locale the AsyncLocalStorage
 * happens to hold, which for a module reached outside a request's layout is
 * the base locale — so a German console would show English rows. The page
 * translates; this decides what is worth saying.
 */
export type AttentionItem =
	| {
			kind: 'blocked-grant';
			severity: 'danger';
			/** Rendered by the page as the agreement's name in the active locale. */
			names: Record<string, string>;
			slug: string;
			href: string;
	  }
	| { kind: 'audit-sink-backlog'; severity: 'danger'; oldestAt: Date; href: string }
	| { kind: 'expiring-grant'; severity: 'warn'; name: string; expiresAt: Date; href: string }
	/** No page to open: the fix is a deployment setting, which the line names. */
	| { kind: 'mail-off'; severity: 'warn'; href: null }
	/** An agent asked its person for something it may not do alone. */
	| {
			kind: 'agent-pending';
			severity: 'warn';
			clientHost: string;
			description: string;
			href: string;
	  };

/**
 * Everything the checks read, gathered once by the caller.
 *
 * The checks take a snapshot rather than a `Db` because the Overview's tiles
 * need the same two sets: querying here as well meant `blockedGrants` and
 * `expiringSoon` each running twice per render of the console's front door,
 * and `blockedGrants` is the heaviest read on the page. Passing the results in
 * also leaves this module synchronous and free of I/O, so the ranking below is
 * a unit test rather than an integration one.
 */
export interface AttentionContext {
	blocked: ReadonlyMap<string, BlockedAgreement[]>;
	expiring: readonly ExpiringGrant[];
	/** Null when the sink is off, which is the default. */
	backlog: { oldestAt: Date } | null;
	/** No `SMTP_URL`: a supported deployment, on which no requester mail is ever sent. */
	mailOff: boolean;
	/** The signed-in person's undecided agent actions (operations spec §Agent modes). */
	pending: readonly { id: string; clientHost: string; description: string }[];
}

export interface AttentionCheck {
	key: string;
	run(context: AttentionContext): AttentionItem[];
}

/**
 * Spec §8.2. Independent checks, shaped like `JOBS`: adding one is one array
 * entry, and no check knows about another.
 *
 * The three A1 draws, and a fourth: mail switched off. Every requester step
 * runs on a link by email, so on a deployment without `SMTP_URL` nobody can
 * confirm a request or open an invitation, and nothing else in the console
 * would say why the queue stays empty. The audit sink earns its place
 * for the reason the sink spec §9 and §10 give: its failure mode is that the
 * compliance record quietly stops leaving the box, and on a deployment with no
 * metrics collector nothing else would say so.
 */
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
		// Nothing an agent asked to confirm runs until its person decides, so an
		// undecided one is work waiting on them, not a fault.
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

/**
 * Every check's items, most severe first. The page shows the top two and
 * collapses the rest; the ranking is here rather than there so the two cannot
 * disagree about what "top" means.
 */
export function attentionItems(context: AttentionContext): AttentionItem[] {
	return ATTENTION_CHECKS.flatMap((check) => check.run(context)).sort(
		(a, b) => RANK[a.severity] - RANK[b.severity]
	);
}
