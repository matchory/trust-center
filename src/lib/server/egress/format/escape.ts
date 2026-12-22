/** Public-form text ends up here: unescaped, a company name could plant a phishing link. */
export function escapeMarkdown(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/[[\]()*_`~#>|-]/g, (match) => `\\${match}`);
}
