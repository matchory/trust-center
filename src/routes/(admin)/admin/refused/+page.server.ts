import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// Where `handle` sends a browser's page navigation to a console route the
// person's role does not include (`refuseRole`). It is on every role's
// allow-list, so it renders in the console's shell, with the navigation that
// role is shown, and the console's error page words the refusal.
export const load: PageServerLoad = () => {
	error(403, { message: 'Your role does not include this page.', code: 'role' });
};
