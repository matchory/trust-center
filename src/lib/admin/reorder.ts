export function moveBefore(ids: readonly string[], id: string, beforeId: string | null): string[] {
	if (!ids.includes(id) || id === beforeId) return [...ids];

	const rest = ids.filter((other) => other !== id);
	const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
	if (at === -1) return [...ids];

	rest.splice(at, 0, id);
	return rest;
}
