/** NFKC folds the full-width characters that spreadsheets and phones produce. */
export function normalizeQuestion(text: string): string {
	return text
		.normalize('NFKC')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[?!.:;\s]+$/u, '');
}
