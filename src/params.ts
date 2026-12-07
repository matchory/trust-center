import { defineParams } from '@sveltejs/kit/params';
import { isUuid } from '#lib/uuid.ts';

export const params = defineParams({
	/**
	 * Every route that takes a record's id is declared `[id=uuid]`, so a malformed
	 * id never matches a route at all and answers 404 like an unknown one, with no
	 * check to remember in each load and action.
	 */
	uuid: (param) => (isUuid(param) ? param : undefined)
});
