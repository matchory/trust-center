import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { deleteFact } from '#lib/server/api/facts.ts';
import { patternsOverlap } from '#lib/server/access/rules.ts';
import { accessRule, domainLabel, label, servicePrincipal } from '#lib/server/db/schema/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { asc, eq, isNotNull } from 'drizzle-orm';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

// Admin only: this page names which external system vouched for which domain,
// and its delete is the lever for a compromised integration (spec §9).
const MESSAGE = 'Facts are restricted to administrators.';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdminRole(locals, MESSAGE);

	const db = getDb();

	const facts = await db
		.select({
			id: domainLabel.id,
			pattern: domainLabel.pattern,
			labelId: domainLabel.labelId,
			labelKey: label.key,
			labelName: label.name,
			assertedAt: domainLabel.assertedAt,
			clientName: servicePrincipal.name
		})
		.from(domainLabel)
		.innerJoin(label, eq(label.id, domainLabel.labelId))
		.innerJoin(servicePrincipal, eq(servicePrincipal.id, domainLabel.assertedBy))
		.orderBy(asc(domainLabel.pattern), asc(label.key));

	// Every rule that requires a label, so each fact can be asked whether any
	// rule could ever consume it.
	const gated = await db
		.select({ pattern: accessRule.pattern, requiredLabelId: accessRule.requiredLabelId })
		.from(accessRule)
		.where(isNotNull(accessRule.requiredLabelId));

	return {
		facts: facts.map((fact) => ({
			...fact,
			// Spec §9 and §12.1's fourth cost: the operator writes the rule for
			// `acme.example`, the CRM asserts `*.acme.example`, and because a bare
			// domain does not match its own wildcard, auto-approval silently never
			// fires. Nothing reports it — the request just goes to review, which
			// is also the correct behaviour for a domain nobody labelled. Caught
			// here at entry rather than discovered at decision time, which is the
			// same discipline `RULE_PATTERN` applies to a rule.
			satisfiesNoRule: !gated.some(
				(rule) =>
					rule.requiredLabelId === fact.labelId && patternsOverlap(rule.pattern, fact.pattern)
			)
		}))
	};
};

export const actions: Actions = {
	delete: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await readForm(event.request);
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		// `deleteFact` records the event itself, and only for a row that existed.
		await deleteFact(getDb(), { id: parsed.data, staffId: staff.id });

		return { deleted: true };
	}
};
