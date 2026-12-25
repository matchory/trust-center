import { nameOf } from '../../admin/names';
import { SHORT_TEXT_MAX } from '../../bounds';
import { getConfig } from '../config';

/** Action names are permanent: the audit log is append-only. */
export function translationAction(type: string): string {
	return `${type}.translation.updated`;
}

export function resolveMetaAction(type: string, wasLive: boolean, isLive: boolean): string {
	if (wasLive === isLive) return `${type}.updated`;
	return isLive ? `${type}.published` : `${type}.withdrawn`;
}

/** Never half a surrogate pair, which jsonb refuses. */
export function auditName(names: Record<string, string>): string | undefined {
	const { defaultLocale } = getConfig();
	const name = nameOf(names, defaultLocale, defaultLocale);
	return name === null ? undefined : name.slice(0, SHORT_TEXT_MAX).replace(/[\ud800-\udbff]$/, '');
}
