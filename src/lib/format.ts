export type FileValidity = 'not-yet-valid' | 'current' | 'expiring' | 'expired';

export const EXPIRY_REMINDER_DAYS = [60, 30, 7] as const;
export const EXPIRING_SOON_DAYS = Math.max(...EXPIRY_REMINDER_DAYS);

export function fileValidity(
	file: { validFrom: Date | null; validUntil: Date | null },
	now: Date = new Date()
): FileValidity {
	if (file.validFrom && file.validFrom.getTime() > now.getTime()) return 'not-yet-valid';
	if (!file.validUntil) return 'current';

	const remainingDays = (file.validUntil.getTime() - now.getTime()) / 86_400_000;
	// `validUntil` is midnight UTC at the start of the last valid day.
	if (remainingDays <= -1) return 'expired';
	if (remainingDays <= EXPIRING_SOON_DAYS) return 'expiring';
	return 'current';
}

export function utcDay(date: Date): string;
export function utcDay(date: Date | null): string | null;
export function utcDay(date: Date | null): string | null {
	return date ? date.toISOString().slice(0, 10) : null;
}

export function formatBytes(bytes: number, locale: string): string {
	const units = ['B', 'kB', 'MB', 'GB'] as const;
	let value = bytes;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000;
		unit += 1;
	}

	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

export function formatCount(value: number, locale: string): string {
	return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

export function formatShare(share: number, locale: string): string {
	return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(
		share
	);
}

/** Minutes up to an hour and a half, hours up to two days, days beyond. */
export function formatDuration(seconds: number, locale: string): string {
	const [value, unit] =
		seconds < 5400
			? [seconds / 60, 'minute']
			: seconds < 172_800
				? [seconds / 3600, 'hour']
				: [seconds / 86_400, 'day'];
	return new Intl.NumberFormat(locale, {
		style: 'unit',
		unit,
		unitDisplay: 'short',
		maximumFractionDigits: value < 10 ? 1 : 0
	}).format(value);
}

export function formatDate(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		timeZone: 'UTC'
	}).format(date);
}

export function formatDay(date: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

const TO_THE_MINUTE = {
	year: 'numeric',
	month: 'short',
	day: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
	timeZone: 'UTC',
	timeZoneName: 'short'
} as const satisfies Intl.DateTimeFormatOptions;

export const formatMinute = (date: Date, locale: string) =>
	new Intl.DateTimeFormat(locale, TO_THE_MINUTE).format(date);

export const formatDateTime = (date: Date, locale: string) =>
	new Intl.DateTimeFormat(locale, { ...TO_THE_MINUTE, second: '2-digit' }).format(date);

/** One sentence per magnitude, so each catalog words its own. */
export function elapsedSentence(
	since: Date,
	say: {
		days: (parts: { days: number; hours: number }) => string;
		hours: (parts: { hours: number }) => string;
		minutes: (parts: { minutes: number }) => string;
		moment: () => string;
	}
): string {
	const { days, hours, minutes } = elapsedParts(since);
	if (days > 0) return say.days({ days, hours });
	if (hours > 0) return say.hours({ hours });
	return minutes > 0 ? say.minutes({ minutes }) : say.moment();
}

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
