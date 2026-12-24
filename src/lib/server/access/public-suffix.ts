import { getPublicSuffix } from 'tldts';

/** Only a wildcard spans the unrelated organizations under a suffix; a bare one is a single domain. */
export function coversPublicSuffix(pattern: string): boolean {
	const p = pattern.trim().toLowerCase();
	if (!p.startsWith('*.')) return false;

	const domain = p.slice(2);
	return getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;
}
