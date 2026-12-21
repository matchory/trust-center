import { regexes } from 'zod/v4/core';

/**
 * The most addresses one invitation form sends. Each is its own transaction and
 * its own mail, so the bound is about what an operator can still read back on
 * the result list, and about how far one wrong paste can reach.
 */
export const MAX_BULK_INVITES = 50;

/**
 * The most addresses one staff member invites in an hour, across submits. Every
 * invitation is a mail to an address the operator typed, so without a bound a
 * staff session is a way to send mail in this organisation's name to anybody,
 * in a loop. Four full forms an hour is more than onboarding a customer's whole
 * review team takes, and far below what would make the sending domain a source
 * of bulk mail.
 */
export const MAX_INVITES_PER_HOUR = 200;

/**
 * The addresses an operator pasted, in the order they pasted them, lowercased,
 * with repeats dropped so one person pasted twice is invited once.
 *
 * Two shapes of paste are understood. A mail client's To field —
 * `"Doe, Jane" <jane@acme.example>, Max <max@acme.example>` — is split into
 * entries on commas, semicolons and new lines once the quoted display names are
 * gone (a quoted name may hold a comma), and an entry with an address in angle
 * brackets contributes only that address: the display name is not an address
 * and must not come back as a refused one. Anything else — a spreadsheet column,
 * addresses separated by spaces — splits on whitespace as well.
 *
 * Not validated: an address that is not one is refused on its own line of the
 * result rather than failing the whole form.
 *
 * Shared by the form's preview and the action, so the domains the operator was
 * shown are the ones the server invites.
 */
export function parseInviteAddresses(text: string): string[] {
	return [...new Set(splitInviteEntries(text).map((entry) => entry.toLowerCase()))];
}

/**
 * `parseInviteAddresses` before it lowercases and drops repeats: the entries as
 * they were written. The address field keeps an entry that cannot become a
 * chip in the field, and it stays as the person typed it.
 */
export function splitInviteEntries(text: string): string[] {
	return text
		.replace(/"[^"]*"/g, ' ')
		.split(/[,;\n]+/)
		.flatMap((entry) => {
			const bracketed = [...entry.matchAll(/<([^<>]*)>/g)].map((match) => match[1]!);
			return bracketed.length > 0 ? bracketed : entry.split(/\s+/);
		})
		.map((part) => part.trim())
		.filter(Boolean);
}

/**
 * How many of the addresses fall under each domain, in first-seen order.
 *
 * The backlog's warning for bulk invitation is one paste mailing a document set
 * to the wrong company. A list of fifty addresses hides that; three domains with
 * their counts do not.
 */
export function domainCounts(addresses: readonly string[]): { domain: string; count: number }[] {
	const counts = new Map<string, number>();

	for (const address of addresses) {
		const at = address.lastIndexOf('@');
		const domain = at >= 0 ? address.slice(at + 1) : '';
		counts.set(domain, (counts.get(domain) ?? 0) + 1);
	}

	return [...counts].map(([domain, count]) => ({ domain, count }));
}

/**
 * Whether an entry is an address an invitation can go to: zod's own email
 * pattern, which is what `z.string().email()` tests, and 254 characters at most,
 * the longest address a mailbox can have and nothing longer worth handing to
 * whatever reads the domain label by label. Here rather than as a zod schema in
 * the action, because the address field decides it as the person types: a check
 * of its own in the browser would one day refuse what the server accepts, or
 * the other way round. The pattern is imported from zod's core, not its schema
 * builder, so the page does not ship the builder for one regular expression.
 */
export function isInviteAddress(address: string): boolean {
	return address.length <= 254 && regexes.email.test(address);
}
