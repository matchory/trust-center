import { getDb } from '#lib/server/db/instance.ts';
import { listAnswersNeedingAttention } from '#lib/server/content/answers.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { dismissAnswerGapOp, listAnswerGapsOp } from '#lib/server/ops/content/answers.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const [answers, gaps] = await Promise.all([
		listAnswersNeedingAttention(getDb()),
		// The same read an agent's `answers.list_gaps` runs, so the console and
		// the agent can never disagree about what is open.
		runOperation(
			listAnswerGapsOp,
			{ staffId: locals.staff!.id, via: { kind: 'console' } },
			{},
			{ locale: locals.locale, ip: clientIp(event) ?? undefined }
		) as Promise<{ id: string; locale: string; question: string; count: number; lastAt: string }[]>
	]);
	return { answers, gaps };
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
