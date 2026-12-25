import { getConfig } from '#lib/server/config/index.ts';
import { portalShell } from '#lib/server/content/portal-shell.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { PagePath } from '#lib/page-path.ts';
import { PORTAL_SECTIONS } from '#lib/portal/sections.ts';
import type { PortalShell } from '#lib/portal/shell.ts';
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
	const shells = await Promise.all(
		locales.map(async (locale) => ({ locale, ...(await portalShell(locale)) }))
	);
	const localesWhere = (offered: (shell: PortalShell) => boolean) =>
		shells.filter(offered).map((shell) => shell.locale);

	// The token-bearing pages stay out: they carry a credential in their query string.
	const paths: { path: PagePath; locales: readonly string[] }[] = [
		{ path: '/', locales },
		...PORTAL_SECTIONS.map((section) => ({
			path: section.path,
			locales: localesWhere((shell) => shell.sections.includes(section.key))
		})),
		{
			path: '/subscribe',
			locales: localesWhere((shell) => !shell.mailOff && shell.topics.length > 0)
		},
		{ path: '/request', locales: localesWhere((shell) => shell.hasGatedDocuments) }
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
