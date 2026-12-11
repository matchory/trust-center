import { z } from 'zod';

const address = z.string().email().max(254);

/**
 * The value as a Reply-To header, if it is exactly one address; `null` if not.
 *
 * For an address this deployment did not validate itself: a staff member's
 * comes from the IdP's `email` claim. A header takes a list, a display name
 * and, through a line break, another header, so anything beyond a single bare
 * address is refused outright rather than cleaned up. Comma, semicolon,
 * whitespace, angle brackets and line breaks are checked by hand as well as by
 * the email check, which is a format test rather than a header-safety one.
 */
export function replyToAddress(value: string | null | undefined): string | null {
	const trimmed = value?.trim() ?? '';
	if (!trimmed || /[,;<>\s]/.test(trimmed)) return null;
	return address.safeParse(trimmed).success ? trimmed : null;
}
