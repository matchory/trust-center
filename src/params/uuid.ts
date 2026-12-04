import type { ParamMatcher } from '@sveltejs/kit';
import { isUuid } from '$lib/uuid';

/**
 * Every route that takes a record's id is declared `[id=uuid]`, so a malformed
 * id never matches a route at all and answers 404 like an unknown one, with no
 * check to remember in each load and action.
 */
export const match: ParamMatcher = isUuid;
