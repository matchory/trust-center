import { z } from 'zod';
import { defineSetting } from '../settings';

export const RESPONSE_TIME_DAYS = [1, 2, 3, 5] as const;
export type ResponseTimeDays = (typeof RESPONSE_TIME_DAYS)[number];

export const responseTimeSchema = z.literal(RESPONSE_TIME_DAYS);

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

export const showsRestrictedAnswersSetting = defineSetting<boolean>(
	'access.shows_restricted_answers',
	z.boolean(),
	false
);
