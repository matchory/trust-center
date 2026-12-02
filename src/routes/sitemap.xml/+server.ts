import { getConfig } from '$lib/server/config';
import { presentSections } from '$lib/server/content/presence';
import { getDb } from '$lib/server/db/instance';
import { localizePath } from '$lib/i18n/locale';
import { PORTAL_SECTIONS } from '$lib/portal/sections';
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
	const { baseUrl, locales } = getConfig();
	const present = await presentSections(getDb());

	// A section appears only when it has something published, by the same
	// answer the navigation and the section's own 404 use, so the sitemap can
	// never list a URL that answers 404. It lists section paths only: no
	// document, gated or not, has a URL of its own here.
	const paths = [
		'/',
		...PORTAL_SECTIONS.filter((section) => present.has(section.key)).map((section) => section.path),
		// Unconditional, unlike the content sections: the subscribe form exists
		// whether or not anything has been published, and it is the one portal
		// page a visitor might search for by name (backlog `SUBSCRIBE-INDEX`).
		// Its two token-bearing siblings stay out — they are `noindex`, and a
		// sitemap entry for a page carrying a credential in its query string
		// would be the worst of both.
		'/subscribe'
	];

	const urls = paths
		.flatMap((path) =>
			locales.map((locale) => {
				const alternates = locales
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
