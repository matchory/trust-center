import { portalShell } from '#lib/server/content/portal-shell.ts';
import type { LayoutServerLoad } from './$types';

// No `setHeaders`: this also runs for `/access`, whose `no-store` it would collide with.
export const load: LayoutServerLoad = ({ locals }) => portalShell(locals.locale);
