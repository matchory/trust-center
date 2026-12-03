import { test as base, type TestInfo } from '@playwright/test';

/**
 * The header adapter-node is told to read the client address from. It has to
 * match `ADDRESS_HEADER` in playwright.config.ts's `webServer.env`, and it is
 * exported so the config can name it once rather than twice.
 *
 * Not `x-forwarded-for`: the adapter applies its `XFF_DEPTH` list-walking to
 * that name specifically, so a header of its own keeps the value the suite
 * sends and the value the server reads the same string.
 */
export const CLIENT_ADDRESS_HEADER = 'x-e2e-client-address';

let issued = 0;

/**
 * Unique for the whole run, not merely per worker. `workerIndex` is monotonic
 * across a run — a worker replaced after a crash gets a fresh one — while
 * `parallelIndex` is handed back out, and a reused address would inherit a
 * bucket that lives for an hour.
 */
function nextAddress(testInfo: TestInfo): string {
	const id = testInfo.workerIndex * 0x10000 + issued++;
	return `10.${(id >> 16) & 0xff}.${(id >> 8) & 0xff}.${id & 0xff}`;
}

/**
 * The suite's `test`, giving every case its own client address.
 *
 * Every rate limiter on a public surface is keyed on the client address —
 * `request:ip` at five per hour, `subscribe:ip` at five, `verify:ip` and
 * `accept:ip` at twenty, `download:ip` at a hundred and twenty — and every
 * Playwright worker connects over the same loopback address. One run therefore
 * shared one
 * five-per-hour submission budget across every spec that submits, which is far
 * fewer than a full run needs.
 *
 * Specs compensated by deleting the rate-limit table before each submission,
 * sparing only `request:email:%`. That bought each spec its own allowance by
 * spending everyone else's, and left the flood case in request.spec.ts two ways
 * to fail under a full run and none when run alone: a concurrent submission
 * could eat the shared allowance and cost it one of the five confirmations it
 * needs first, or the *address* limiter rather than the email one could produce
 * the refusal it asserts. That is FLOOD-FLAKE, and it is why no spec deletes
 * that table any more.
 *
 * A test that submits more than a limiter allows still gets refused — which is
 * the point, and what the flood case relies on. What it no longer depends on is
 * what any other test did.
 */
export const test = base.extend<{ clientAddress: string }>({
	// The empty pattern is required, not stylistic: Playwright reads the
	// destructured names to build the fixture graph, and refuses a plain
	// parameter here.
	clientAddress: async ({}, use, testInfo) => {
		await use(nextAddress(testInfo));
	},

	// The option rather than the `context` fixture, because `request`
	// (APIRequestContext) reads the same option: a case that posts directly is
	// then isolated on the same terms as one that drives a page. A request that
	// arrives without the header is not an error — `clientIp()` swallows what
	// the adapter throws — it silently lands in the shared `unknown` bucket
	// instead, so every case has to carry it, which is why this is an override
	// on `test` rather than something a spec opts into.
	extraHTTPHeaders: async ({ extraHTTPHeaders, clientAddress }, use) => {
		await use({ ...extraHTTPHeaders, [CLIENT_ADDRESS_HEADER]: clientAddress });
	}
});

export { expect, type Page } from '@playwright/test';
