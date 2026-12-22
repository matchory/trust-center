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
