/**
 * The Content-Security-Policy every response that carries stored bytes leaves
 * with: logos, typefaces, documents and acceptance records.
 *
 * The page policy in `vite.config.ts` reaches only what SvelteKit renders; a
 * `+server.ts` response carries no policy unless it sets one. Without this, an
 * SVG logo opened as a top-level document ran its script in the trust center's
 * origin, with the session of whoever opened it (F-01). `sandbox` gives such a
 * document an opaque origin and no script, whatever it contains, and
 * `default-src 'none'` lets it fetch nothing. What an SVG needs to draw itself
 * stays: inline style and embedded `data:` images. Set on downloads too, which
 * leave as attachments, so the rule is "stored bytes" and not a list of types
 * someone has to remember to extend.
 */
export const STORED_BYTES_CSP =
	"default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
