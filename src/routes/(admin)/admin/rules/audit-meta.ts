/**
 * What an `access_rule.*` audit event publishes about a rule.
 *
 * The whole rule, because a rule decides who gets documents without a human
 * in the loop and the audit row is the only place a deleted one survives —
 * **except the note body**. `ruleSchema.note` is 500 characters of operator
 * free text, and `meta` is published verbatim to every `activity:read`
 * consumer, in a column that can never be corrected, deleted or redacted and
 * that the requester-erasure path does not touch. It is not requester personal
 * data by the audit log's invariant, but it is the one `meta` field an operator
 * can type a customer name or a deal detail into, and in practice they do.
 *
 * `noteLength` keeps the audit fact — a note of this size was set, `0` for none
 * — without the text. The note itself is unaffected: it is still stored on
 * `access_rule`, still shown on the rules page, and still editable and
 * deletable, which is precisely what the audit column is not.
 *
 * Here rather than in `$lib/server/access/rules.ts` because it is a property of
 * the two routes that write these events, not of rule evaluation, and there are
 * three call sites across the two of them (create, update, delete).
 */
export function ruleAuditMeta(rule: {
	pattern: string;
	action: string;
	tiers: readonly string[];
	priority: number;
	requiredLabelId: string | null;
	note: string | null;
}): Record<string, unknown> {
	return {
		pattern: rule.pattern,
		action: rule.action,
		tiers: rule.tiers,
		priority: rule.priority,
		requiredLabelId: rule.requiredLabelId,
		noteLength: rule.note?.length ?? 0
	};
}
