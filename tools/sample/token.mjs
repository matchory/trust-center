import { chromium } from '@playwright/test';

const origin = (process.env.SAMPLE_BASE_URL ?? process.env.BASE_URL ?? '').replace(/\/$/, '');
if (!origin)
	throw new Error('Set SAMPLE_BASE_URL or BASE_URL to the origin of a running instance.');

// A slot account of its own: signing in revokes that person's other sessions.
const ACCOUNT = process.env.SAMPLE_ACCOUNT ?? 'admin99';
const SCOPES = ['content:read', 'content:write', 'content:publish'];

const browser = await chromium.launch();
try {
	const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
	await page.goto(`${origin}/auth/sso/login`);
	await page.getByPlaceholder('Enter any login').fill(ACCOUNT);
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();
	const consent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await consent.isVisible().catch(() => false)) await consent.click();
	await page.waitForURL(/\/admin$/);

	await page.goto(`${origin}/en/admin/api-clients/new`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('api-client-name').fill('Sample data seed');
	for (const scope of SCOPES) await page.getByTestId(`api-client-scope-${scope}`).check();
	await page.getByTestId('api-client-strong-confirm').check();
	await page.getByTestId('save-bar-save').click();
	await page.waitForURL(/\/admin\/api-clients\/[0-9a-f-]{36}\?add=credential$/);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('credential-kind-bearer').check();
	await page.getByTestId('credential-secret-add').click();
	const secret = (await page.getByTestId('credential-secret-value').textContent())?.trim();
	if (!secret) throw new Error('The console showed no secret.');
	process.stdout.write(`${secret}\n`);
} finally {
	await browser.close();
}
