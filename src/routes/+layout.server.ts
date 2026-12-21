import { redirect } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding, pageBranding } from '#lib/server/content/branding.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, url }) => {
	// Every page lives at a locale-prefixed URL, so an unprefixed request is
	// negotiated once and redirected. That keeps every content URL stable and
	// cacheable, and makes canonical/hreflang answerable (Task 17).
	if (locals.pathLocale === null) {
		redirect(302, `${localizePath(url.pathname, locals.locale)}${url.search}`);
	}

	// Reroute maps every locale prefix to the same route id, so without
	// reading something URL-derived here too, SvelteKit would treat
	// client-side navigation between /de and /en as not requiring this load
	// to rerun, and `data.locale` would never update.
	void url.pathname;

	const { baseUrl, locales, defaultLocale } = getConfig();
	return {
		baseUrl,
		locale: locals.locale,
		locales,
		defaultLocale,
		branding: pageBranding(await getBranding(getDb())),
		// For the bar that takes a signed-in staff member from the portal and the
		// error pages back to the console. Per person, so `handle` sends every page this
		// reaches a staff member on as `private, no-store`, never as the portal's
		// shared-cache answer: a portal page carries it only for the staff member
		// whose own session it names.
		staffEmail: locals.staff?.email ?? null
	};
};
