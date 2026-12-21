export type FileValidity = 'not-yet-valid' | 'current' | 'expiring' | 'expired';

/** Documents inside this window of their expiry are flagged, not hidden. */
const EXPIRING_SOON_DAYS = 60;

export function fileValidity(
	file: { validFrom: Date | null; validUntil: Date | null },
	now: Date = new Date()
): FileValidity {
	if (file.validFrom && file.validFrom.getTime() > now.getTime()) return 'not-yet-valid';
	if (!file.validUntil) return 'current';

	const remainingDays = (file.validUntil.getTime() - now.getTime()) / 86_400_000;
	if (remainingDays < 0) return 'expired';
	if (remainingDays <= EXPIRING_SOON_DAYS) return 'expiring';
	return 'current';
}

/**
 * A date column that holds a day (midnight UTC) as the day it means,
 * YYYY-MM-DD: what an operation speaks of and what `<input type="date">` wants.
 */
export function utcDay(date: Date | null): string | null {
	return date ? date.toISOString().slice(0, 10) : null;
}

export function formatBytes(bytes: number, locale: string): string {
	// Intl handles the separators; the unit step is ours. Byte units are SI
	// here (kB, MB) rather than binary, matching what a file manager shows.
	const units = ['B', 'kB', 'MB', 'GB'] as const;
	let value = bytes;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000;
		unit += 1;
	}

	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

export function formatDate(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		timeZone: 'UTC'
	}).format(date);
}

/**
 * A day for a visitor to read, with the month in words where the locale writes
 * it so. `formatDate`'s numeric form is ambiguous in English: a reviewer used
 * to day-first dates reads "12/01/2028" as January when the certificate runs
 * to December. Medium style is "Jan 12, 2028" in English and stays
 * "12.01.2028" in German, where the numeric order is unambiguous.
 */
export function formatDay(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

/**
 * Audit timestamps, always in UTC and always saying so. A log read by someone
 * correlating it with server logs must not silently shift by the reader's
 * offset, so the zone is part of the rendered string rather than implied.
 *
 * The month in words: "12/09/2026, 07:35:18 AM" was a December date an English
 * reader used to day-first could take for September. The seconds stay — two
 * events in one minute must not look simultaneous on the screen made for
 * reconciling them.
 */
export function formatDateTime(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
		timeZone: 'UTC',
		timeZoneName: 'short'
	}).format(date);
}

/**
 * An update's publication date, to the minute and always saying UTC: the
 * editor's date field takes UTC, and a date read beside it in another zone
 * would disagree with what the field shows.
 */
export function formatMinute(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone: 'UTC',
		timeZoneName: 'short'
	}).format(date);
}

/**
 * How long something has been waiting, split the way A1 and A3 both draw it —
 * `2 d 4 h`. The caller picks the sentence, because the Overview says "Oldest
 * has waited …" and the request header says "waiting …"; what is shared is the
 * arithmetic, which was written twice before phase 6 and is the kind of
 * duplicate that drifts by a rounding rule nobody compares.
 *
 * Clamped at zero: a clock skew between the database and the renderer must read
 * as "just now", never as a negative age.
 *
 * Callers branch on `days > 0` and render a different sentence under a day,
 * because "0 d 4 h" reads as a rounding artefact rather than as four hours.
 */
export function elapsedParts(
	since: Date,
	now = new Date()
): { days: number; hours: number; minutes: number } {
	const elapsed = Math.max(0, now.getTime() - since.getTime());
	return {
		days: Math.floor(elapsed / 86_400_000),
		hours: Math.floor((elapsed % 86_400_000) / 3_600_000),
		minutes: Math.floor((elapsed % 3_600_000) / 60_000)
	};
}
