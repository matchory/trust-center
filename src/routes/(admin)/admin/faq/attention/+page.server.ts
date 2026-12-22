import { getDb } from '#lib/server/db/instance.ts';
import { listAnswersNeedingAttention } from '#lib/server/content/answers.ts';
import { formAction, runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { dismissAnswerGapOp, listAnswerGapsOp } from '#lib/server/ops/content/answers.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async (event) => {
	const [answers, gaps] = await Promise.all([
		listAnswersNeedingAttention(getDb()),
		runConsoleOperation(event, listAnswerGapsOp, {})
	]);
	return { answers, gaps, breadcrumb: m.admin_attention() };
};

export const actions: Actions = {
	dismiss: formAction(dismissAnswerGapOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
