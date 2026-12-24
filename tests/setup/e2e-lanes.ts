type Lane = { match: RegExp; grep?: RegExp; grepInvert?: RegExp };

const A11Y = /portal-a11y\.serial\.spec\.ts$/;
// Against Playwright's full title: project, file, describes and title, joined by spaces.
const A11Y_DEFAULT = /spec\.ts default theme /;

/**
 * A full run is several Playwright runs side by side, each with a database and servers of its own.
 * The serial specs change what the whole portal shows, so each lane runs its files one at a time,
 * in file-name order, on a database nothing else writes to. The accessibility matrix is the longest
 * file by far, and its two themes share nothing, so each is a lane. Longest first: the runner starts
 * them in this order and the last ones wait for a free slot.
 */
export const SERIAL_LANES = {
	portal: { match: /portal-(?!a11y\.)[^/]*\.serial\.spec\.ts$/ },
	'admin-c': { match: /admin-[c-z][^/]*\.serial\.spec\.ts$/ },
	'portal-a11y-default': { match: A11Y, grep: A11Y_DEFAULT },
	'portal-a11y-fixture': { match: A11Y, grepInvert: A11Y_DEFAULT },
	'admin-a': { match: /admin-[0-9ab][^/]*\.serial\.spec\.ts$/ }
} as const satisfies Record<string, Lane>;

export type SerialLane = keyof typeof SERIAL_LANES;

export const isSerialLane = (lane: string | undefined): lane is SerialLane =>
	lane !== undefined && lane in SERIAL_LANES;

export const serialLane = (lane: SerialLane): Lane => SERIAL_LANES[lane];

/** The serial specs no lane runs, or that two patterns claim: a new one has to match exactly one. */
export function unassigned(files: readonly string[]): string[] {
	const patterns = new Set(Object.values(SERIAL_LANES).map((lane) => lane.match));
	return files.filter((file) => [...patterns].filter((match) => match.test(file)).length !== 1);
}
