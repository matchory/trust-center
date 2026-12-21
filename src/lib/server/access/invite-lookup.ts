import { and, asc, desc, ilike, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { requester } from '../db/schema';
import { domainOf } from '../identity/requester';
import { ruleMatchedDomains } from '../nda/acceptance';
import type { Db } from '../db';

/**
 * What the invitation form asks as the operator types: who is already known,
 * and which company an address's domain belongs to. Answered per question
 * rather than loaded with the page, so a known person is known however many
 * people there are, and the page does not carry every requester's address.
 *
 * Two questions with two audiences. Looking up addresses the operator already
 * has (`lookupInvitees`) is what saying "already known, the details on record
 * are kept" needs, and an approver inviting is owed that. Searching requesters
 * by a fragment (`searchInvitees`) is browsing the requester list, which is an
 * admin's (`/admin/requesters` is admin-only); the endpoint keeps it so.
 * Purged people are never answered: their address is a pseudonym.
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

/**
 * Known people whose address or name contains `query`, most recently seen
 * first, leaving out the addresses already chosen so a full list of
 * suggestions is still offered when the first few are taken.
 */
export async function searchInvitees(
	db: Db,
	query: string,
	exclude: readonly string[] = []
): Promise<KnownInvitee[]> {
	const needle = query.trim();
	if (needle.length < INVITEE_SEARCH_MIN) return [];
	const pattern = `%${literal(needle)}%`;
	const chosen = exclude.map((email) => email.trim().toLowerCase());

	return db
		.select({ email: requester.email, name: requester.name, company: requester.company })
		.from(requester)
		.where(
			and(
				isNull(requester.purgedAt),
				or(ilike(requester.email, pattern), ilike(requester.name, pattern)),
				chosen.length > 0 ? notInArray(requester.email, chosen) : undefined
			)
		)
		.orderBy(desc(requester.firstSeenAt))
		.limit(INVITEE_SEARCH_LIMIT);
}

export interface InviteeLookup {
	email: string;
	known: KnownInvitee | null;
	company: string | null;
}

/**
 * For each address, the person on record, if any, and otherwise the company
 * its domain belongs to; three queries however many addresses a paste holds.
 *
 * A company only for a domain an operator has ruled on (`ruleMatchedDomains`:
 * an `auto_approve` rule with no label condition), the line `validAcceptance`
 * draws for the same reason. Nothing in the schema tells a company's domain
 * from `gmail.com`, and on an unruled domain one requester's company would be
 * offered as every other address's. Where there is a rule, the company most of
 * that domain's people gave.
 */
export async function lookupInvitees(db: Db, emails: readonly string[]): Promise<InviteeLookup[]> {
	const addresses = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
	if (addresses.length === 0) return [];

	const knownRows = await db
		.select({ email: requester.email, name: requester.name, company: requester.company })
		.from(requester)
		.where(and(inArray(requester.email, addresses), isNull(requester.purgedAt)));
	const known = new Map(knownRows.map((row) => [row.email, row]));

	const domains = [
		...new Set(
			addresses
				.filter((email) => !known.has(email))
				.map(domainOf)
				.filter(Boolean)
		)
	];
	const ruled = [...(await ruleMatchedDomains(db, domains))];

	const companies = new Map<string, string>();
	if (ruled.length > 0) {
		// Per domain, its most given company: ordered so the first row of each
		// domain is the one, and the latest seen breaks a tie.
		const rows = await db
			.select({
				domain: requester.companyDomain,
				company: requester.company
			})
			.from(requester)
			.where(
				and(
					inArray(requester.companyDomain, ruled),
					isNull(requester.purgedAt),
					ne(requester.company, '')
				)
			)
			.groupBy(requester.companyDomain, requester.company)
			.orderBy(
				asc(requester.companyDomain),
				desc(sql`count(*)`),
				desc(sql`max(${requester.firstSeenAt})`)
			);
		for (const row of rows) {
			if (!companies.has(row.domain)) companies.set(row.domain, row.company);
		}
	}

	return addresses.map((email) => {
		const person = known.get(email) ?? null;
		return {
			email,
			known: person,
			company: person ? person.company || null : (companies.get(domainOf(email)) ?? null)
		};
	});
}
