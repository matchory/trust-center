import { z } from 'zod';

/**
 * Free text a visitor types, refused when it holds control characters: a NUL fails the `text`
 * column as a 500, and a line break in a name shapes the company access report's Markdown.
 */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** The same set without tab, line feed and carriage return, which a textarea sends. */
const CONTROL_BUT_LAYOUT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const refusal = { message: 'must not contain control characters', params: { reason: 'control' } };

/** A name, a company: one line, no C0 control characters and no DEL. */
export const singleLineText = () => z.string().refine((value) => !CONTROL.test(value), refusal);

/** A purpose or a note: line breaks and tabs kept, every other C0 control and DEL refused. */
export const multiLineText = () =>
	z.string().refine((value) => !CONTROL_BUT_LAYOUT.test(value), refusal);

/** Whether a parse failed on one of these refinements rather than on length or presence. */
export function refusedForControl(error: z.ZodError): boolean {
	const issue = error.issues[0];
	return issue?.code === 'custom' && issue.params?.reason === 'control';
}

/**
 * At most `max` characters of text a caller wrote, for a column that keeps it
 * for good. Counted by code point, so a cut never leaves half a surrogate
 * pair, and without NUL: neither is valid JSON text, and Postgres refuses the
 * `jsonb` that holds one, turning a refusal the caller should see into a 500.
 */
export function clipText(value: string, max: number): string {
	return Array.from(value.replace(/\u0000/g, ''))
		.slice(0, max)
		.join('');
}
