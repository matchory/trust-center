// Excel discards a leading TAB or CR and reads what follows, so both count as formula openers.
const FORMULA_LEAD = /^[=+\-@\t\r]/;

// Quoting does not stop formula injection: a spreadsheet strips the quotes first. `ua` is a
// stranger's text.
export function csvField(value: string | null): string {
	const text = value ?? '';
	const guarded = FORMULA_LEAD.test(text) ? `'${text}` : text;
	return `"${guarded.replace(/"/g, '""')}"`;
}

export function csvRow(fields: readonly (string | null)[]): string {
	return fields.map(csvField).join(',');
}
