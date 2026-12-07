import { listAnswersForAdmin } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ answers: await listAnswersForAdmin(getDb()) });
