import { z } from 'zod';

// A NUL fails the `text` column as a 500, and a line break would shape the access report's
// Markdown.
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Without tab, line feed and carriage return, which a textarea sends. */
const CONTROL_BUT_LAYOUT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const refusal = { message: 'must not contain control characters', params: { reason: 'control' } };

export const singleLineText = () => z.string().refine((value) => !CONTROL.test(value), refusal);

export const multiLineText = () =>
	z.string().refine((value) => !CONTROL_BUT_LAYOUT.test(value), refusal);

export function refusedForControl(error: z.ZodError): boolean {
	const issue = error.issues[0];
	return issue?.code === 'custom' && issue.params?.reason === 'control';
}

/** Postgres refuses a `jsonb` that holds half a surrogate pair or a NUL. */
export function clipText(value: string, max: number): string {
	return Array.from(value.replace(/\u0000/g, ''))
		.slice(0, max)
		.join('');
}
