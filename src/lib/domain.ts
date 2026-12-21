/**
 * A vendor's website as typed into the console, reduced to what the domain
 * field holds: the host alone. People paste the address bar, so a scheme, a
 * path, a port and a trailing dot are dropped here; whether what is left is a
 * hostname at all is the operation's to decide (`domainField`), not this.
 */
export function domainFromInput(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
		.replace(/[/?#].*$/, '')
		.replace(/^[^@]*@/, '')
		.replace(/:\d*$/, '')
		.replace(/\.$/, '');
}
