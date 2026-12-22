import type { SubmitFunction } from '$app/forms';
import { tick } from 'svelte';
import { announcer } from '#lib/admin/announcer.svelte.ts';
import { guarded } from '#lib/admin/submit-guard.svelte.ts';
import { m } from '#lib/paraglide/messages.js';

type Settle = Exclude<Awaited<ReturnType<SubmitFunction>>, void>;

/**
 * What a confirmed action does once answered (`ConfirmAction`): the disclosure
 * closes, the outcome is said, and focus goes somewhere that is still there. A
 * refusal leaves it open beside its reason.
 *
 * For the enhance of the form the confirming button submits, which is the
 * disclosure's own, or one elsewhere on the page where forms cannot nest. That
 * page passes its own `settle`; without one the answer is applied as usual.
 */
export function confirmed(settle: Settle = ({ update }) => update()): SubmitFunction {
	return guarded(({ submitter, formElement }) => async (opts) => {
		// Read before the reload, which may take this row and change its label.
		const details = (submitter ?? formElement).closest('details');
		const summary = details?.querySelector<HTMLElement>('summary[data-confirm]');
		const label = summary?.getAttribute('aria-label') ?? summary?.textContent.trim() ?? '';
		const said = m.admin_confirm_done({ action: label });
		const alike = [...document.querySelectorAll<HTMLElement>('summary[data-confirm]')].filter(
			(other) => other.dataset.confirm === summary?.dataset.confirm
		);
		const at = alike.findIndex((other) => other === summary);

		await settle(opts);
		const { result } = opts;
		if (result.type !== 'success' && result.type !== 'redirect') return;
		// Closed, so a disclosure that stays on the page (a key rotated, a row
		// still listed) does not sit open asking to confirm what is already done.
		if (details) details.open = false;
		announcer.say(said);
		// A redirect's new page places focus itself.
		if (result.type === 'redirect') return;

		// The confirming button is hidden or gone, and SvelteKit has put focus on
		// the page's body. Back to where the person was; where the row went, to
		// the one that took its place, the one before it, or the page's heading.
		await tick();
		const next = [summary, ...alike.slice(at + 1), ...alike.slice(0, at).reverse()].find(
			(candidate) => candidate?.isConnected
		);
		if (next) return next.focus();
		const heading = document.querySelector<HTMLElement>('main h1');
		if (!heading) return;
		heading.tabIndex = -1;
		heading.focus({ preventScroll: true });
	});
}
