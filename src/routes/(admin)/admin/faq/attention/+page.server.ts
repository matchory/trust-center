import { getDb } from '#lib/server/db/instance.ts';
import { listAnswersNeedingAttention } from '#lib/server/content/answers.ts';
import { formAction, runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { dismissAnswerGapOp, listAnswerGapsOp } from '#lib/server/ops/content/answers.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async (event) => {
	const [answers, gaps] = await Promise.all([
		listAnswersNeedingAttention(getDb()),
		// The same read an agent's `answers.list_gaps` runs, so the console and
		// the agent can never disagree about what is open.
		runConsoleOperation(event, listAnswerGapsOp, {})
	]);
	// The page's own name, for the top bar's last crumb and the tab.
	return { answers, gaps, breadcrumb: m.admin_attention() };
};

// A second submit of the same form finds the gap already gone: the page stays
// as it is and still says it is dismissed, which is what the person asked for.
export const actions: Actions = {
	dismiss: formAction(dismissAnswerGapOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
