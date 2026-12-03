/**
 * The characters a spreadsheet reads as the opening of a formula rather than as
 * text. `=` and `+` are the familiar pair; `-` because a leading minus is read
 * as negation before it is read as part of a number, `@` because Excel resolves
 * it as a function reference, and TAB and CR because Excel discards them and
 * then reads whatever follows.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/**
 * Quote every field, double any embedded quote — RFC 4180, applied uniformly
 * rather than only where a value happens to contain a comma — and prefix a
 * formula-leading value with an apostrophe.
 *
 * That prefix is not RFC 4180's business, and it is not cosmetic. A spreadsheet
 * strips a field's quotes *before* deciding whether the cell is a formula, so
 * quoting is no mitigation: `"=cmd|'/c calc'!A0"` opens as a live DDE payload.
 * The column that makes this reachable is `ua`, the one export column carrying
 * free text an unauthenticated stranger chose — every other column is an id, an
 * action name, a timestamp, or `meta`, which serialises to `{…}`. So the path
 * runs from the public portal to whatever an auditor opens this file in, which
 * is precisely the tool that executes a leading `=`.
 *
 * The prefix costs fidelity, and that is the trade taken deliberately: a reader
 * sees one leading apostrophe on a value that would otherwise have run as code,
 * and the original is recovered by dropping it. Nothing this export emits
 * legitimately begins with one of these characters — `seq` and `at` begin with a
 * digit, the rest are ids and action names — so in practice only a hostile value
 * ever pays it.
 *
 * Here rather than in either route that uses it: the audit export wrote it, and
 * the request queue's export reuses it *because* of the hardening above (spec
 * §9.1). Two copies of a formula-injection rule is one copy that stops being
 * applied. The `ua` column named above is still the reachable path — every
 * column the request export publishes is an id, an address a requester typed
 * into a form, a status or a count — and the guard is applied uniformly rather
 * than per column for exactly that reason.
 */
export function csvField(value: string | null): string {
	const text = value ?? '';
	const guarded = FORMULA_LEAD.test(text) ? `'${text}` : text;
	return `"${guarded.replace(/"/g, '""')}"`;
}

export function csvRow(fields: readonly (string | null)[]): string {
	return fields.map(csvField).join(',');
}
