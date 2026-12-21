/**
 * The two ways a reorderable list moves a row, as pure functions over ids.
 *
 * Both return a new array and leave the input alone: the table keeps the
 * server's order as its fallback until the response arrives, and an in-place
 * move would overwrite it. An id that is not in the list returns the list
 * unchanged rather than throwing, because a drop that names a row from a
 * re-rendered list is a stale event, not a bug worth a broken page.
 */

/** One step up or down, clamped at the ends: the first row moved up stays first. */
export function moveBy(ids: readonly string[], id: string, delta: -1 | 1): string[] {
	const from = ids.indexOf(id);
	const to = from + delta;
	const next = [...ids];
	if (from === -1 || to < 0 || to >= ids.length) return next;

	next[from] = ids[to]!;
	next[to] = id;
	return next;
}

/** Before `beforeId`, or to the end for `null`. */
export function moveBefore(ids: readonly string[], id: string, beforeId: string | null): string[] {
	if (!ids.includes(id) || id === beforeId) return [...ids];

	const rest = ids.filter((other) => other !== id);
	const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
	if (at === -1) return [...ids];

	rest.splice(at, 0, id);
	return rest;
}
