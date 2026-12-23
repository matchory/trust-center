/**
 * A full run is several Playwright runs side by side, each with a database and servers of its own.
 * The serial specs change what the whole portal shows, so each lane runs its files one at a time,
 * in file-name order, on a database nothing else writes to.
 */
export const SERIAL_LANES = {
	'portal-a11y': /portal-a11y\.serial\.spec\.ts$/,
	portal: /portal-(?!a11y\.)[^/]*\.serial\.spec\.ts$/,
	'admin-a': /admin-[0-9ab][^/]*\.serial\.spec\.ts$/,
	'admin-c': /admin-[c-z][^/]*\.serial\.spec\.ts$/
} as const;

export type SerialLane = keyof typeof SERIAL_LANES;

export const isSerialLane = (lane: string | undefined): lane is SerialLane =>
	lane !== undefined && lane in SERIAL_LANES;

/** The serial specs no lane runs, or that two would: a new one has to land in exactly one. */
export function unassigned(files: readonly string[]): string[] {
	return files.filter(
		(file) => Object.values(SERIAL_LANES).filter((lane) => lane.test(file)).length !== 1
	);
}
