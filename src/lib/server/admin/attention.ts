import { blockedGrants } from '../access/blocked';
import { expiringSoon } from '../access/expiry';
import { auditSinkBacklog } from '../auditsink/status';
import { EXPIRING_WINDOW_DAYS } from './overview';
import type { Db } from '../db';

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
			locales: string[];
			href: string;
	  }
	| { kind: 'audit-sink-backlog'; severity: 'danger'; oldestAt: Date; href: string }
	| { kind: 'expiring-grant'; severity: 'warn'; name: string; expiresAt: Date; href: string };

export interface AttentionCheck {
	key: string;
	run(db: Db, options: AttentionOptions): Promise<AttentionItem[]>;
}

export interface AttentionOptions {
	locales: readonly string[];
	/** Overridable so a test can ask an empty registry what it says. */
	checks?: readonly AttentionCheck[];
}

/**
 * Spec §8.2. Independent checks, shaped like `JOBS`: adding one is one array
 * entry, and no check knows about another.
 *
 * These three and no more — the three A1 draws. The audit sink earns its place
 * for the reason the sink spec §9 and §10 give: its failure mode is that the
 * compliance record quietly stops leaving the box, and on a deployment with no
 * metrics collector nothing else would say so.
 */
export const ATTENTION_CHECKS: AttentionCheck[] = [
	{
		key: 'blocked-grants',
		async run(db, options) {
			const blocked = await blockedGrants(db, options.locales);

			return [...blocked.values()].flatMap((agreements) =>
				agreements.map((agreement) => ({
					kind: 'blocked-grant' as const,
					severity: 'danger' as const,
					names: agreement.names,
					slug: agreement.slug,
					locales: agreement.locales,
					href: '/admin/grants'
				}))
			);
		}
	},
	{
		key: 'audit-sink-backlog',
		async run(db) {
			// Null on a deployment with the sink off, which is the default — and
			// the guard is inside `auditSinkBacklog`, ahead of its memo, so this
			// costs no query there.
			const backlog = await auditSinkBacklog(db);
			if (!backlog) return [];

			return [
				{
					kind: 'audit-sink-backlog' as const,
					severity: 'danger' as const,
					oldestAt: backlog.oldestAt,
					href: '/admin/settings/integrations'
				}
			];
		}
	},
	{
		key: 'expiring-grants',
		async run(db) {
			const expiring = await expiringSoon(db, { days: EXPIRING_WINDOW_DAYS });

			return expiring.map((grant) => ({
				kind: 'expiring-grant' as const,
				severity: 'warn' as const,
				name: grant.name,
				expiresAt: grant.expiresAt,
				href: '/admin/grants'
			}));
		}
	}
];

const RANK: Record<AttentionSeverity, number> = { danger: 0, warn: 1 };

/**
 * Every check's items, most severe first. The page shows the top two and
 * collapses the rest; the ranking is here rather than there so the two cannot
 * disagree about what "top" means.
 *
 * Checks run concurrently and independently: one returning nothing is the
 * healthy case, and none of them can see another's result.
 */
export async function attentionItems(db: Db, options: AttentionOptions): Promise<AttentionItem[]> {
	const checks = options.checks ?? ATTENTION_CHECKS;
	const results = await Promise.all(checks.map((check) => check.run(db, options)));

	return results.flat().sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}
