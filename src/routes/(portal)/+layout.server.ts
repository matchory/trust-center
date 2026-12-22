import { portalShell } from '#lib/server/content/portal-shell.ts';
import type { LayoutServerLoad } from './$types';

// No `setHeaders` here, deliberately: this load runs for every portal page,
// the gated `/access` subtree included, and each page states its own
// cacheability. A header set here would either make the public pages
// uncacheable or collide with `/access`'s `no-store`. What it reads is public
// and the same for every visitor, so it changes neither answer.
export const load: LayoutServerLoad = ({ locals }) => portalShell(locals.locale);
