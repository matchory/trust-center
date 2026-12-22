import { z } from 'zod';
import { isScope, STRONG_SCOPES, type Scope } from '#lib/scopes.ts';

/**
 * What the store trusts and does not check: the lengths the page promises, and
 * a scope that exists. Scopes and labels are read from repeated fields, one per
 * checked box.
 */
export const principalSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		description: z.string().trim().max(500),
		scopes: z.array(z.string().refine(isScope)).transform((scopes) => scopes as Scope[]),
		labelIds: z.array(z.string().uuid())
	})
	.transform((principal) => ({
		...principal,
		// The labels only mean something with `facts:write`: the page hides them
		// without it, and a box still ticked under the hidden field must not be
		// stored for a scope the client does not hold.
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

/**
 * Whether saving needs the second checkbox: only a strong scope that the client
 * does not hold already. A client that keeps a scope it was given before is not
 * being given it again, and asking each time would teach the box away.
 */
export function addsStrongScope(previous: readonly Scope[], next: readonly Scope[]): boolean {
	return STRONG_SCOPES.some((scope) => next.includes(scope) && !previous.includes(scope));
}

/**
 * End of the chosen day, as the token page reads it: `<input type="date">`
 * submits `YYYY-MM-DD`, and a credential expiring "today" must not be dead on
 * arrival. `null` for no expiry, `'invalid'` for a date that is not one or is
 * already past.
 */
export function readExpiry(value: FormDataEntryValue | null): Date | null | 'invalid' {
	const text = String(value ?? '').trim();
	if (!text) return null;

	const date = new Date(`${text}T23:59:59.999Z`);
	if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) return 'invalid';

	return date;
}
