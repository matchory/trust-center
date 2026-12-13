/**
 * The form of a question that two phrasings of the same question share:
 * what outcomes, variants and gaps are keyed on. NFKC folds full-width and
 * compatibility characters (spreadsheets and phones produce both), and the
 * trailing marks go because "Do you encrypt data?" and "Do you encrypt data"
 * are the same question to every reader.
 */
export function normalizeQuestion(text: string): string {
	return text
		.normalize('NFKC')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[?!.:;\s]+$/u, '');
}
