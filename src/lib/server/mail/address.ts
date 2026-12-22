import { z } from 'zod';

const address = z.string().email().max(254);

// The IdP's value goes into a header, which could take a list or, through a line break, another
// header.
export function replyToAddress(value: string | null | undefined): string | null {
	const trimmed = value?.trim() ?? '';
	if (!trimmed || /[,;<>\s]/.test(trimmed)) return null;
	return address.safeParse(trimmed).success ? trimmed : null;
}
