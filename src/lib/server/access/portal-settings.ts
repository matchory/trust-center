import { z } from 'zod';
import { defineSetting } from '../settings';

/**
 * Two statements the public request page makes on the operator's behalf. They
 * live here rather than in branding because they describe how access requests
 * are handled, not how the portal looks.
 */
export const RESPONSE_TIME_DAYS = [1, 2, 3, 5] as const;
export type ResponseTimeDays = (typeof RESPONSE_TIME_DAYS)[number];

export const responseTimeSchema = z.literal(RESPONSE_TIME_DAYS);

/**
 * Null is a real configuration, and the fresh-deployment one: the request page
 * then promises no timeframe.
 */
export const responseTimeSetting = defineSetting<ResponseTimeDays | null>(
	'access.response_time_days',
	responseTimeSchema.nullable(),
	null
);

export const refusesPersonalEmailSetting = defineSetting<boolean>(
	'access.refuses_personal_email',
	z.boolean(),
	false
);
