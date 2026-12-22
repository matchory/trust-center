// Named fields, and the note only by its length: `meta` is published verbatim and can never be
// redacted, and the note is free text.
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
