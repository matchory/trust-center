export function parsePatterns(raw: FormDataEntryValue | null): string[] {
	return String(raw ?? '')
		.split(/[\n,]/)
		.map((pattern) => pattern.trim())
		.filter((pattern) => pattern.length > 0);
}
