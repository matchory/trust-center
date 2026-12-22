import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
import { parseConfig, type AppConfig } from './parse';

let cached: AppConfig | undefined;

/** Parsed lazily: `vite build` imports this without a configured environment. */
export function getConfig(): AppConfig {
	return (cached ??= parseConfig(process.env, COMPILED_LOCALES));
}

export type { AppConfig } from './parse';
