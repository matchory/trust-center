import { test as base, type TestInfo } from '@playwright/test';
import { markScriptless } from '../helpers/hydration';

/** Not `x-forwarded-for`: the adapter treats that name as a list and walks it by `XFF_DEPTH`. */
export const CLIENT_ADDRESS_HEADER = 'x-e2e-client-address';

let issued = 0;

/**
 * `workerIndex`, not `parallelIndex`: a reused address would inherit an hour-long rate-limit
 * bucket.
 */
function nextAddress(testInfo: TestInfo): string {
	const id = testInfo.workerIndex * 0x10000 + issued++;
	return `10.${(id >> 16) & 0xff}.${(id >> 8) & 0xff}.${id & 0xff}`;
}

/**
 * Rate limiters key on the client address and every worker connects over loopback, so each case
 * gets an address of its own.
 */
export const test = base.extend<{ clientAddress: string }>({
	// Playwright reads the destructured names to build its fixtures and refuses a plain parameter.
	clientAddress: async ({}, use, testInfo) => {
		await use(nextAddress(testInfo));
	},

	// The option, not the `context` fixture: `request` reads it too. A call without the header lands
	// silently in the shared `unknown` bucket.
	extraHTTPHeaders: async ({ extraHTTPHeaders, clientAddress }, use) => {
		await use({ ...extraHTTPHeaders, [CLIENT_ADDRESS_HEADER]: clientAddress });
	},

	page: async ({ page, javaScriptEnabled }, use) => {
		if (javaScriptEnabled === false) markScriptless(page);
		await use(page);
	}
});

export { expect, type Page } from '@playwright/test';
