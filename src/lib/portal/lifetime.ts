import { m } from '../paraglide/messages.js';
import { assertIsLocale } from '../paraglide/runtime.js';

export function linkLifetime(minutes: number, locale?: string): string {
	const options = locale ? { locale: assertIsLocale(locale) } : undefined;
	return minutes >= 60 && minutes % 60 === 0
		? m.portal_request_hours({ count: minutes / 60 }, options)
		: m.portal_request_minutes({ count: minutes }, options);
}
