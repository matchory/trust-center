import { getConfig } from '#lib/server/config/index.ts';
import { presentSections } from '#lib/server/content/presence.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { RequestHandler } from './$types';

const escapeXml = (value: string) =>
	value.replace(/[<>&'"]/g, (char) =>
		char === '<'
			? '&lt;'
			: char === '>'
				? '&gt;'
				: char === '&'
					? '&amp;'
					: char === "'"
						? '&apos;'
						: '&quot;'
	);

export const GET: RequestHandler = async ({ setHeaders }) => {
	const { baseUrl, locales, defaultLocale } = getConfig();
	const db = getDb();
	// Asked once per locale, as the layout asks it: a section whose content
	// exists in one language only is a page in that language only.
	const present = new Map(
		await Promise.all(
			locales.map(
				async (locale) => [locale, await presentSections(db, { locale, defaultLocale })] as const
			)
		)
	);

	// A section appears only when it has something published, by the same
	// answer the navigation and the section's own 404 use, so the sitemap can
	// never list a URL that answers 404. It lists section paths only: no
	// document, gated or not, has a URL of its own here.
	const paths: { path: string; locales: readonly string[] }[] = [
		{ path: '/', locales },
		...PORTAL_SECTIONS.map((section) => ({
			path: section.path,
			locales: locales.filter((locale) => present.get(locale)?.has(section.key))
		})),
		// Not content sections: the request form exists whether or not anything
		// has been published, and so does the subscribe form, but that one only
		// says mail is unavailable where no mail server is configured, so it is
		// listed only where it can subscribe anybody. Both are pages a visitor
		// might search for by name ("… SOC 2 report request"). The token-bearing
		// pages beside them stay out: they are `noindex`, and a sitemap entry for
		// a page carrying a credential in its query string would be the worst of
		// both.
		...(getConfig().mail.smtpUrl ? [{ path: '/subscribe', locales }] : []),
		{ path: '/request', locales }
	];

	const urls = paths
		.flatMap(({ path, locales: offered }) =>
			offered.map((locale) => {
				const alternates = offered
					.map(
						(alternate) =>
							`\t\t<xhtml:link rel="alternate" hreflang="${alternate}" href="${escapeXml(
								`${baseUrl}${localizePath(path, alternate)}`
							)}" />`
					)
					.join('\n');

				return `\t<url>\n\t\t<loc>${escapeXml(`${baseUrl}${localizePath(path, locale)}`)}</loc>\n${alternates}\n\t</url>`;
			})
		)
		.join('\n');

	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=600, must-revalidate' });

	return new Response(
		`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`,
		{ headers: { 'content-type': 'application/xml; charset=utf-8' } }
	);
};
