/** Drizzle wraps the driver's error, so its code sits on `cause`. */
export function pgErrorCode(cause: unknown): string | undefined {
	for (const candidate of [cause, (cause as { cause?: unknown })?.cause]) {
		if (typeof candidate !== 'object' || candidate === null) continue;
		const code = (candidate as { code?: unknown }).code;
		if (typeof code === 'string') return code;
	}

	return undefined;
}

/** Postgres truncates constraint names to 63 characters. */
export function pgConstraintName(cause: unknown): string | undefined {
	for (const candidate of [cause, (cause as { cause?: unknown })?.cause]) {
		if (typeof candidate !== 'object' || candidate === null) continue;
		const name = (candidate as { constraint_name?: unknown }).constraint_name;
		if (typeof name === 'string') return name;
	}

	return undefined;
}
