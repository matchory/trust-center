import { locales } from '../paraglide/runtime.js';

// URL prefixes use this, not `getConfig().locales`: a disabled locale must 404, not read as a slug.
export const COMPILED_LOCALES: readonly string[] = locales;
