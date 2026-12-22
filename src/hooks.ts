import type { Reroute } from '@sveltejs/kit/hooks';
import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
import { stripLocale } from '#lib/i18n/locale.ts';

// The compiled set, not the enabled one: this also runs in the browser, without server config.
export const reroute: Reroute = ({ url }) => stripLocale(url.pathname, COMPILED_LOCALES).path;
