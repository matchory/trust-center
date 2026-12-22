import { z } from 'zod';
import { isScope, STRONG_SCOPES, type Scope } from '#lib/scopes.ts';

export const principalSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		description: z.string().trim().max(500),
		scopes: z.array(z.string().refine(isScope)).transform((scopes) => scopes as Scope[]),
		labelIds: z.array(z.string().uuid())
	})
	.transform((principal) => ({
		...principal,
		// A box ticked and then hidden with its scope must not be stored for a client without it.
		labelIds: principal.scopes.includes('facts:write') ? principal.labelIds : []
	}));

export function readPrincipalForm(form: FormData) {
	return principalSchema.safeParse({
		name: form.get('name') ?? '',
		description: form.get('description') ?? '',
		scopes: form.getAll('scopes').map(String),
		labelIds: form.getAll('labelIds').map(String)
	});
}

export function addsStrongScope(previous: readonly Scope[], next: readonly Scope[]): boolean {
	return STRONG_SCOPES.some((scope) => next.includes(scope) && !previous.includes(scope));
}

export function readExpiry(value: FormDataEntryValue | null): Date | null | 'invalid' {
	const text = String(value ?? '').trim();
	if (!text) return null;

	const date = new Date(`${text}T23:59:59.999Z`);
	if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) return 'invalid';

	return date;
}
