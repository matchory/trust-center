import { listLabels } from '$lib/server/access/labels';
import { getDb } from '$lib/server/db/instance';
import { requireAdmin } from '../guard';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	// Offered even when empty: an operator who has not created a label yet must
	// see that the field exists, or `facts:write` looks like a capability with
	// no configuration behind it.
	return { labels: await listLabels(getDb()) };
};

// No `actions` here on purpose (spec §9.7): the form on this route posts to the
// *list* route's `mint`, so the response renders the list with the reveal above
// the table. A route with a load and no actions is the shape that says the form
// it serves is not the thing that handles it.
