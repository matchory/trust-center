import { and, asc, desc, ilike, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { requester } from '../db/schema';
import { domainOf } from '../identity/requester';
import { ruleMatchedDomains } from '../nda/acceptance';
import type { Db } from '../db';
import type { Invitee } from './requests';

export const INVITEE_SEARCH_MIN = 2;
const INVITEE_SEARCH_LIMIT = 8;

const literal = (text: string) => text.replace(/[\\%_]/g, (match) => `\\${match}`);

/** Browses the requester list, so its endpoint must keep it to admins. */
export async function searchInvitees(
	db: Db,
	query: string,
	exclude: readonly string[] = []
): Promise<Invitee[]> {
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
	known: Invitee | null;
	company: string | null;
}

/**
 * Offers a company only for a rule-matched domain: on any other (`gmail.com`) one requester's
 * company would be shown for every address.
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
		// Ordered so the first row of each domain is its most given company.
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
