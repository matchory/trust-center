const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a value has the shape of a uuid. Every id in a URL is checked with
 * this before it reaches a uuid column: Postgres answers a malformed one with
 * a cast error, which is a 500 where the page should have said 404, and a
 * malformed id must be indistinguishable from an unknown one.
 */
export function isUuid(value: string): boolean {
	return UUID.test(value);
}
