/**
 * How long a shared cache may serve a portal page before asking again. The
 * console's rail quotes it ("appears there within {seconds} seconds"), so the
 * sentence and the header cannot drift apart: both read this.
 *
 * Outside `#lib/server/**` because the console's page renders the sentence.
 */
export const PORTAL_CACHE_SECONDS = 60;

/** A cookie-free portal page: never cached by the browser, shared caches for `PORTAL_CACHE_SECONDS`. */
export const PORTAL_CACHE_CONTROL = `public, max-age=0, s-maxage=${PORTAL_CACHE_SECONDS}, must-revalidate`;
