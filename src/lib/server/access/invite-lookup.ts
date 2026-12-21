import { and, desc, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm';
import { requester } from '../db/schema';
import { domainOf } from '../identity/requester';
import { domainIsRuleMatched } from '../nda/acceptance';
import type { Db } from '../db';

/**
 * What the invitation form asks as the operator types: who is already known,
 * and which company an address's domain belongs to. Answered per question
 * rather than loaded with the page, so a known person is known however many
 * people there are, and the page does not carry every requester's address.
 *
 * Shown to an approver as well as to an admin, which widens nothing: every
 * requester came from a request or an invitation, and the request queue and
 * the grants list already show an approver each one's address, name and
 * company. Purged people are never answered: their address is a pseudonym.
 */

/** The fewest characters a search answers to: one letter matches half the table. */
export const INVITEE_SEARCH_MIN = 2;
const INVITEE_SEARCH_LIMIT = 8;

export interface KnownInvitee {
	email: string;
	name: string;
	company: string;
}

/** `%` and `_` typed by the operator are characters, not wildcards. */
const literal = (text: string) => text.replace(/[\\%_]/g, (match) => `\\${match}`);

/** Known people whose address or name contains `query`, most recently seen first. */
export async function searchInvitees(db: Db, query: string): Promise<KnownInvitee[]> {
	const needle = query.trim();
	if (needle.length < INVITEE_SEARCH_MIN) return [];
	const pattern = `%${literal(needle)}%`;

	return db
		.select({ email: requester.email, name: requester.name, company: requester.company })
		.from(requester)
		.where(
			and(
				isNull(requester.purgedAt),
				or(ilike(requester.email, pattern), ilike(requester.name, pattern))
			)
		)
		.orderBy(desc(requester.firstSeenAt))
		.limit(INVITEE_SEARCH_LIMIT);
}

/**
 * The person on record for an address, if any, and otherwise the company its
 * domain belongs to.
 *
 * A company only for a domain an operator has ruled on (`domainIsRuleMatched`:
 * an `auto_approve` rule with no label condition), the line `validAcceptance`
 * draws for the same reason. Nothing in the schema tells a company's domain
 * from `gmail.com`, and on an unruled domain one requester's company would be
 * offered as every other address's. Where there is a rule, the company most of
 * that domain's people gave.
 */
export async function lookupInvitee(
	db: Db,
	email: string
): Promise<{ known: KnownInvitee | null; company: string | null }> {
	const address = email.trim().toLowerCase();

	const [known] = await db
		.select({ email: requester.email, name: requester.name, company: requester.company })
		.from(requester)
		.where(and(eq(requester.email, address), isNull(requester.purgedAt)))
		.limit(1);
	if (known) return { known, company: known.company || null };

	const domain = domainOf(address);
	if (!domain || !(await domainIsRuleMatched(db, domain))) return { known: null, company: null };

	const [row] = await db
		.select({ company: requester.company })
		.from(requester)
		.where(
			and(
				eq(requester.companyDomain, domain),
				isNull(requester.purgedAt),
				ne(requester.company, '')
			)
		)
		.groupBy(requester.company)
		.orderBy(desc(sql`count(*)`), desc(sql`max(${requester.firstSeenAt})`))
		.limit(1);

	return { known: null, company: row?.company ?? null };
}
