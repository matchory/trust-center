import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '../../i18n/locale';
import type { AppPath } from '../../page-path';

export function requireAdminRole(locals: App.Locals, message: string): { id: string } {
	if (locals.staff?.role !== 'admin') {
		error(403, message);
	}
	return { id: locals.staff.id };
}

/** The staff cookie is `SameSite=Lax`: a link on another site would record an export as theirs. */
export function redirectForeignNavigation(
	event: Pick<RequestEvent, 'request' | 'locals' | 'url'>,
	page: AppPath
): void {
	if (foreign(event)) redirect(303, localizePath(page, event.locals.locale));
}

function foreign({ request, url }: Pick<RequestEvent, 'request' | 'url'>): boolean {
	const site = request.headers.get('sec-fetch-site');
	if (site !== null) return site === 'cross-site' || site === 'same-site';
	const referer = request.headers.get('referer');
	if (referer === null) return false;
	try {
		return new URL(referer).origin !== url.origin;
	} catch {
		return true;
	}
}
