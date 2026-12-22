const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres answers a malformed uuid with a cast error: a 500 where a 404 belongs. */
export function isUuid(value: string): boolean {
	return UUID.test(value);
}
