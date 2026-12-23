import type { ClientInit } from '@sveltejs/kit/hooks';
import { assertIsLocale, overwriteGetLocale } from '#lib/paraglide/runtime.js';

// Paraglide's client strategy could pick another locale than the server rendered.
export const init: ClientInit = () => {
	overwriteGetLocale(() => assertIsLocale(document.documentElement.lang));
};
