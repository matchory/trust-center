export function initials(name: string | null | undefined, email?: string | null): string {
	const fromName = words(name ?? '');
	const parts = fromName.length > 0 ? fromName : words(localPart(email ?? ''));

	if (parts.length === 0) return '?';
	// Spread, not index, so a surrogate pair is never cut in half.
	if (parts.length === 1) return [...parts[0]!].slice(0, 2).join('').toUpperCase();

	return ([...parts[0]!][0]! + [...parts.at(-1)!][0]!).toUpperCase();
}

function localPart(email: string): string {
	return email
		.split('@')[0]!
		.split('+')[0]!
		.replace(/[._-]+/g, ' ');
}

function words(text: string): string[] {
	return text.split(/\s+/).filter(Boolean);
}
