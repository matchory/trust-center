import { ruleSchema } from '#lib/server/access/rules.ts';

/** The create and the edit form post the same fields (`RuleFields.svelte`), parsed once. */
export function readRuleForm(form: FormData) {
	return ruleSchema.safeParse({
		pattern: form.get('pattern'),
		action: form.get('action'),
		tiers: form.getAll('tiers').map(String),
		priority: form.get('priority') ?? 100,
		requiredLabelId: form.get('requiredLabelId') ?? '',
		note: form.get('note') ?? ''
	});
}
