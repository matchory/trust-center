/** The page CSP does not reach `+server.ts` responses, and an uploaded SVG could run script here. */
export const STORED_BYTES_CSP =
	"default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
