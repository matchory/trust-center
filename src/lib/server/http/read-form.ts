/** Browsers submit a textarea's line breaks as CRLF, but `maxlength` counts each as one. */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n');

export async function readForm(request: Pick<Request, 'formData'>): Promise<FormData> {
	const form = new FormData();
	for (const [name, value] of await request.formData()) {
		if (typeof value === 'string') form.append(name, toLf(value));
		else form.append(name, value);
	}
	return form;
}
