import { getConfig } from '#lib/server/config/index.ts';
import { presentSections } from '#lib/server/content/presence.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { LayoutServerLoad } from './$types';

// No `setHeaders`: this also runs for `/access`, whose `no-store` it would collide with.
export const load: LayoutServerLoad = async ({ locals }) => {
	const present = await presentSections(getDb(), {
		locale: locals.locale,
		defaultLocale: getConfig().defaultLocale
	});
	return {
		sections: PORTAL_SECTIONS.map((section) => section.key).filter((key) => present.has(key)),
		mailOff: !getConfig().mail.smtpUrl
	};
};
