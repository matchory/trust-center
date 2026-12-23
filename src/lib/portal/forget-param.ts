import { afterNavigate, replaceState } from '$app/navigation';
import { page } from '$app/state';

/** For a message said once: a reload or a shared address does not repeat it. */
export function forgetParam(name: string): void {
	afterNavigate(() => {
		if (!page.url.searchParams.has(name)) return;
		const url = new URL(page.url.href);
		url.searchParams.delete(name);
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		replaceState(url, page.state);
	});
}
