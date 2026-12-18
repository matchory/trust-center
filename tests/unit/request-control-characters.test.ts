import { describe, expect, it } from 'vitest';
import { actions } from '../../src/routes/(portal)/request/+page.server';

/**
 * A NUL in a request form reached the `text` column, which refused it as a 500
 * whose log line carried every value of the insert; a line break in a name
 * shaped the company access report. Both are refused at the form's schema,
 * before anything is limited, stored or mailed, so no database is needed here.
 */
function submission(fields: Record<string, string>) {
	const url = new URL('/en/request?/request', 'https://trust.example.test');
	const body = new FormData();
	for (const [name, value] of Object.entries({
		email: 'someone@acme.example',
		name: 'Nina Example',
		company: 'Acme',
		everything: 'on',
		...fields
	}))
		body.append(name, value);
	return {
		url,
		params: {},
		request: new Request(url, { method: 'POST', body }),
		locals: { locale: 'en', pathLocale: 'en', requester: null } as unknown as App.Locals,
		route: { id: '/(portal)/request' },
		getClientAddress: () => '198.51.100.9',
		setHeaders: () => {}
	} as never;
}

describe('the request form', () => {
	it.each([
		['name', 'Nina\u0000Example'],
		['name', 'Eve\n\n+ Mallory Fake accepted mutual-nda'],
		['company', 'Acme\r\nHolding'],
		['justification', 'Vendor review\u0000']
	])('refuses a control character in %s as that field, not as a 500', async (field, value) => {
		const result = await actions.request!(submission({ [field]: value }));
		expect(result).toMatchObject({ status: 400, data: { field, control: true } });
	});
});
