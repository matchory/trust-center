import { hasRequestableDocument } from '#lib/server/access/requests.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { hasPublicCertification } from '#lib/server/content/certifications.ts';
import { presentSections } from '#lib/server/content/presence.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import { offeredTopics } from '#lib/portal/update-kinds.ts';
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
	const [canRequest, hasCertification] = await Promise.all([
		hasRequestableDocument(db),
		hasPublicCertification(db)
	]);

	const paths: { path: string; locales: readonly string[] }[] = [
		{ path: '/', locales },
		...PORTAL_SECTIONS.map((section) => ({
			path: section.path,
			locales: locales.filter((locale) => present.get(locale)?.has(section.key))
		})),
		// Not content sections, and listed only where they lead somewhere, by the
		// answers the pages themselves use: the request form only while a gated
		// document is published (otherwise the page says there is nothing to
		// request), the subscribe form only with a mail server and a topic the
		// portal offers in that language. Both are pages a visitor might search
		// for by name ("… SOC 2 report request"). The token-bearing pages beside
		// them stay out: they are `noindex`, and a sitemap entry for a page
		// carrying a credential in its query string would be the worst of both.
		{
			path: '/subscribe',
			locales: getConfig().mail.smtpUrl
				? locales.filter(
						(locale) => offeredTopics([...(present.get(locale) ?? [])], hasCertification).length > 0
					)
				: []
		},
		{ path: '/request', locales: canRequest ? locales : [] }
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
