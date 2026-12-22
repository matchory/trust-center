import { defineParams } from '@sveltejs/kit/params';
import { isUuid } from '#lib/uuid.ts';

export const params = defineParams({
	uuid: (param) => (isUuid(param) ? param : undefined)
});
