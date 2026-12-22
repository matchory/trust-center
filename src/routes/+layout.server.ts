import { redirect } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding, pageBranding } from '#lib/server/content/branding.ts';
import { portalShell } from '#lib/server/content/portal-shell.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ depends, locals, route, url }) => {
	if (locals.pathLocale === null) {
		redirect(302, `${localizePath(url.pathname, locals.locale)}${url.search}`);
	}

	// Read so this load reruns between `/de` and `/en`, which share a route id.
	void url.pathname;

	depends('app:branding');

	const { baseUrl, locales, defaultLocale } = getConfig();
	return {
		baseUrl,
		locale: locals.locale,
		locales,
		defaultLocale,
		branding: pageBranding(await getBranding(getDb())),
		// Per person: `handle` must send every page that carries it as `private, no-store`.
		staffEmail: locals.staff?.email ?? null,
		// For the root error page, which an unmatched address gets without the portal layout.
		shell: route.id === null ? await portalShell(locals.locale) : null
	};
};
