/**
 * Line breaks as one LF each. A browser submits every one in a textarea as
 * CRLF, while its `maxlength` and the field's own value count one character,
 * so text that just fit was refused by a server that counted two.
 */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * A submitted form with its texts' line breaks as `toLf` leaves them, files
 * untouched. Every form a person fills in is read through this, before any
 * length is checked or any text stored; an API's body is not a form and stays
 * as it was sent.
 */
export async function readForm(request: Pick<Request, 'formData'>): Promise<FormData> {
	const form = new FormData();
	for (const [name, value] of await request.formData()) {
		if (typeof value === 'string') form.append(name, toLf(value));
		else form.append(name, value);
	}
	return form;
}
