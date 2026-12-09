/**
 * A module of its own, with no imports, because the egress job imports it: a
 * message catalog in the job's import graph makes every cold import of the jobs
 * module pay for the whole catalog.
 *
 * The two reasons the system itself writes into `event_endpoint.disabled_reason`
 * and into the `event_endpoint.disabled` event's `meta`. Stored in English
 * because the event is permanent and read by every locale; the console turns
 * these two back into the reader's language (`endpointDisabledReason`), and a
 * reason an operator typed is shown as they typed it. One module for both,
 * so the writer and the reader cannot drift: a reworded constant would leave
 * every later row in English on a German console.
 */
export const OPERATOR_DISABLE_REASON = 'disabled by an operator';

export function staleDisableReason(hours: number): string {
	return `no delivery succeeded in ${hours} hours`;
}

/** Matches `staleDisableReason` for any hour count, so rows written before a change to the threshold still read. */
export const STALE_DISABLE_REASON = /^no delivery succeeded in (\d+) hours$/;
