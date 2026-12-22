import { m } from '../paraglide/messages.js';
import { assertIsLocale } from '../paraglide/runtime.js';

/**
 * How long a link lasts, said the same way on the page that promises it and in
 * the mail that carries it: whole hours as hours, anything else in minutes
 * rather than rounded into a promise the link does not keep.
 *
 * `locale` for the mail renderer, which runs with no request in scope; a page
 * leaves it out and gets the request's.
 */
export function linkLifetime(minutes: number, locale?: string): string {
	const options = locale ? { locale: assertIsLocale(locale) } : undefined;
	return minutes >= 60 && minutes % 60 === 0
		? m.portal_request_hours({ count: minutes / 60 }, options)
		: m.portal_request_minutes({ count: minutes }, options);
}
