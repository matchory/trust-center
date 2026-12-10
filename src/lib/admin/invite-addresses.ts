/**
 * The most addresses one invitation form sends. Each is its own transaction and
 * its own mail, so the bound is about what an operator can still read back on
 * the result list, and about how far one wrong paste can reach.
 */
export const MAX_BULK_INVITES = 50;

/**
 * The addresses an operator pasted, in the order they pasted them: split on
 * whitespace, commas and semicolons — what a mail client's address field or a
 * spreadsheet column produces — lowercased, and with repeats dropped, so one
 * person pasted twice is invited once.
 *
 * Not validated: an address that is not one is refused on its own line of the
 * result rather than failing the whole form.
 *
 * Shared by the form's preview and the action, so the domains the operator was
 * shown are the ones the server invites.
 */
export function parseInviteAddresses(text: string): string[] {
	return [
		...new Set(
			text
				.split(/[\s,;]+/)
				.map((part) => part.trim().toLowerCase())
				.filter(Boolean)
		)
	];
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
