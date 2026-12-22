export const MAX_BULK_INVITES = 50;

/** Each invitation mails an address the operator typed: this bounds a session used to send spam. */
export const MAX_INVITES_PER_HOUR = 200;

/** Reads a mail client's To field, whose quoted names may hold commas, or a plain list. */
export function parseInviteAddresses(text: string): string[] {
	const addresses = text
		.replace(/"[^"]*"/g, ' ')
		.split(/[,;\n]+/)
		.flatMap((entry) => {
			const bracketed = [...entry.matchAll(/<([^<>]*)>/g)].map((match) => match[1]!);
			return bracketed.length > 0 ? bracketed : entry.split(/\s+/);
		})
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);

	return [...new Set(addresses)];
}

export function domainCounts(addresses: readonly string[]): { domain: string; count: number }[] {
	const counts = new Map<string, number>();

	for (const address of addresses) {
		const at = address.lastIndexOf('@');
		const domain = at >= 0 ? address.slice(at + 1) : '';
		counts.set(domain, (counts.get(domain) ?? 0) + 1);
	}

	return [...counts].map(([domain, count]) => ({ domain, count }));
}
