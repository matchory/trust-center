/**
 * Two letters standing in for a person in a list (A1, A2: the circle beside a
 * requester). The name wins when there is one; otherwise the address's local
 * part, split where people split names in addresses. Never empty: an avatar
 * with nothing in it reads as a broken image.
 */
export function initials(name: string | null | undefined, email?: string | null): string {
	const fromName = words(name ?? '');
	const parts = fromName.length > 0 ? fromName : words(localPart(email ?? ''));

	if (parts.length === 0) return '?';
	// Spread, not index: the first *character*, so "Ölçer" gives "Ö" and not
	// half of a surrogate pair.
	if (parts.length === 1) return [...parts[0]!].slice(0, 2).join('').toUpperCase();

	return ([...parts[0]!][0]! + [...parts.at(-1)!][0]!).toUpperCase();
}

/** The address's local part as words: `t-berg+trust@…` reads as "t berg". */
function localPart(email: string): string {
	return email
		.split('@')[0]!
		.split('+')[0]!
		.replace(/[._-]+/g, ' ');
}

function words(text: string): string[] {
	return text.split(/\s+/).filter(Boolean);
}
