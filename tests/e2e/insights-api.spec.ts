import { expect, test } from './fixtures';
import { createApiClientViaAdmin, signInAsAdmin } from '../helpers/admin';

test('an API client with insights:read reads a figure for the period it names', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['insights:read']);
	const bearer = { authorization: `Bearer ${token}` };

	const headline = await request.get(
		'/api/v2/insights/headline?from=2021-03-01&to=2021-03-07&timezone=Europe%2FBerlin&compare=true',
		{ headers: bearer }
	);
	expect(headline.status()).toBe(200);
	expect(await headline.json()).toMatchObject({
		period: {
			from: '2021-02-28T23:00:00.000Z',
			to: '2021-03-07T23:00:00.000Z',
			timezone: 'Europe/Berlin',
			days: 7
		},
		requests: 0,
		medianDecisionSeconds: null,
		previous: { period: { from: '2021-02-21T23:00:00.000Z' }, requests: 0 }
	});

	const activity = await request.get('/api/v2/insights/activity?window=7', { headers: bearer });
	expect(activity.status()).toBe(200);
	const series = await activity.json();
	expect(series.unit).toBe('day');
	expect(series.requests.length).toBeGreaterThanOrEqual(7);
	expect(series.requests[0]).toEqual({
		start: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
		approved: expect.any(Number),
		denied: expect.any(Number),
		open: expect.any(Number)
	});

	for (const [query, field] of [
		['timezone=%2B02:00', 'timezone'],
		['window=seven', 'window'],
		['from=2021-03-01', 'to'],
		['window=7&window=30', 'window']
	] as const) {
		const refused = await request.get(`/api/v2/insights/headline?${query}`, { headers: bearer });
		expect(refused.status(), query).toBe(422);
		expect(refused.headers()['content-type']).toContain('application/problem+json');
		expect((await refused.json()).field, query).toBe(field);
	}

	const content = await request.get('/api/v2/controls', { headers: bearer });
	expect(content.status()).toBe(403);
});

test('an API client without insights:read is told the scope, and no token is a 401', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['content:read']);

	const refused = await request.get('/api/v2/insights/companies', {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(refused.status()).toBe(403);
	expect(await refused.json()).toMatchObject({ scope: 'insights:read' });

	const anonymous = await request.get('/api/v2/insights/companies');
	expect(anonymous.status()).toBe(401);
});

test('the OpenAPI document describes an insight with its query parameters', async ({ request }) => {
	const response = await request.get('/api/v2/openapi.json');
	expect(response.status()).toBe(200);
	const document = await response.json();
	const operation = document.paths['/insights/activity'].get;
	expect(operation.operationId).toBe('insights.activity');
	expect(operation.parameters.map((parameter: { name: string }) => parameter.name)).toEqual(
		expect.arrayContaining(['window', 'from', 'to', 'timezone', 'company', 'tier'])
	);
});
