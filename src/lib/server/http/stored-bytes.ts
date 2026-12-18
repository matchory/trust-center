/**
 * The policy for every response that carries uploaded bytes. The page CSP does
 * not reach a `+server.ts` response, and an SVG logo opened directly would
 * otherwise run script in the trust center's origin (F-01).
 */
export const STORED_BYTES_CSP =
	"default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
