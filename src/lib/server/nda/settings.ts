import { z } from 'zod';
import { getConfig } from '../config';
import { defineSetting } from '../settings';
import { ACCEPTANCE_SCOPES } from '../../nda-types';
import type { AcceptanceScope } from '../../nda-types';

export { ACCEPTANCE_SCOPES };
export type { AcceptanceScope };

export const defaultTemplateSetting = defineSetting<string | null>(
	'nda.default_template_id',
	z.string().uuid().nullable(),
	null
);

export const acceptanceScopeSetting = defineSetting<AcceptanceScope>(
	'nda.acceptance_scope',
	z.enum(ACCEPTANCE_SCOPES),
	'person'
);

export const acceptanceDueDaysSetting = defineSetting<number>(
	'nda.acceptance_due_days',
	z.number().int().positive().max(3650),
	() => getConfig().ndaAcceptanceDueDays
);
