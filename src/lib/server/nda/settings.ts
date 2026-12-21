import { z } from 'zod';
import { getConfig } from '../config';
import { defineSetting } from '../settings';
import { ACCEPTANCE_SCOPES } from '../../nda-types';
import type { AcceptanceScope } from '../../nda-types';

// Re-exported so server modules read unchanged, exactly as
// `server/access/scope.ts` reads `SCOPE_TIERS` from `access-types.ts`.
export { ACCEPTANCE_SCOPES };
export type { AcceptanceScope };

/**
 * Which template covers the `nda` tier when nobody names one. `null` is a
 * valid, correct configuration — it is the state a fresh deployment is in — so
 * `null` *is* the default.
 */
export const defaultTemplateSetting = defineSetting<string | null>(
	'nda.default_template_id',
	z.string().uuid().nullable(),
	null
);

/**
 * Whether an acceptance is valid per person or per company domain (§6.3).
 * `person` is the default — the safe one, where every signature names somebody.
 */
export const acceptanceScopeSetting = defineSetting<AcceptanceScope>(
	'nda.acceptance_scope',
	z.enum(ACCEPTANCE_SCOPES),
	'person'
);

/**
 * How many days a requester has to accept before an approval lapses (§7.4). The
 * stored setting wins over `NDA_ACCEPTANCE_DUE_DAYS`, so an operator can change
 * it without a redeploy.
 */
export const acceptanceDueDaysSetting = defineSetting<number>(
	'nda.acceptance_due_days',
	z.number().int().positive().max(3650),
	() => getConfig().ndaAcceptanceDueDays
);
