import { z } from 'zod';

/**
 * Free text a visitor types, refused at the schema when it holds what no
 * keyboard puts in a form field. A NUL is refused by the `text` column itself
 * (22021), which turned a public form into a 500; a line break in a name or a
 * company starts new blocks in the Markdown the company access report is built
 * from. A browser's single-line input drops both, so only a hand-made request
 * carries them, and refusing it costs nobody anything.
 *
 * The refinement names its reason, as `textField`'s does, so a page can tell
 * this refusal from a missing or overlong value.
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
