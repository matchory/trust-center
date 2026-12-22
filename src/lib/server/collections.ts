export function groupByKey<T, K extends string>(
	rows: readonly T[],
	key: (row: T) => K
): Map<K, T[]> {
	const map = new Map<K, T[]>();
	for (const row of rows) {
		const bucket = map.get(key(row));
		if (bucket) bucket.push(row);
		else map.set(key(row), [row]);
	}
	return map;
}

export function countByKey<T, K extends string>(
	rows: readonly T[],
	key: (row: T) => K
): Map<K, number> {
	const map = new Map<K, number>();
	for (const row of rows) {
		const k = key(row);
		map.set(k, (map.get(k) ?? 0) + 1);
	}
	return map;
}

export function dedupeBy<T>(items: readonly T[], key: (item: T) => string): T[] {
	return [...new Map(items.map((item) => [key(item), item])).values()];
}
