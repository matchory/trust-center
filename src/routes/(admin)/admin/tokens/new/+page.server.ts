import { listLabels } from '#lib/server/access/labels.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { requireAdmin } from '../guard';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdmin(locals);

	return {
		// Offered even when empty: an operator who has not created a label yet
		// must see that the field exists, or `facts:write` looks like a
		// capability with no configuration behind it.
		labels: await listLabels(getDb()),
		// A rejected mint arrives as a redirect carrying the field it tripped on,
		// because this route has no action to return a result from — see `mint`
		// in `../+page.server.ts`. Read here rather than from `page.url` in the
		// component, so URL state the page renders a decision from lives where
		// the other admin screens keep theirs (`parseGrantSegment` in
		// `grants/+page.server.ts` is the precedent).
		rejectedField: url.searchParams.get('error')
	};
};

// No `actions` here on purpose (spec §9.7): the form on this route posts to the
// *list* route's `mint`, so the response renders the list with the reveal above
// the table. A route with a load and no actions is the shape that says the form
// it serves is not the thing that handles it.
