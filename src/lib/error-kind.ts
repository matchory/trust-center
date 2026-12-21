/**
 * Which sentence an error page says, by status class. The three error pages
 * (root, portal, console) word each kind for their own reader, but decide the
 * kind the same way, so a status never reads as "not found" on one page and
 * "something went wrong" on another.
 *
 * - `not-found`: a 404. The page or the record does not exist, or was deleted.
 * - `forbidden`: a 403. This person may not open it.
 * - `refused`: any other 4xx. The route said why in its message, and that
 *   message is what the page shows.
 * - `fault`: a 5xx, or anything out of range. The server's fault, with the
 *   reference `handleError` returned.
 */
export type ErrorKind = 'not-found' | 'forbidden' | 'refused' | 'fault';

export function errorKind(status: number): ErrorKind {
	if (status === 404) return 'not-found';
	if (status === 403) return 'forbidden';
	if (status >= 400 && status < 500) return 'refused';
	return 'fault';
}
