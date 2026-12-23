import type { SubmitFunction } from '$app/forms';
import { tick } from 'svelte';
import { announcer } from '#lib/admin/announcer.svelte.ts';
import { guarded } from '#lib/admin/submit-guard.svelte.ts';
import { m } from '#lib/paraglide/messages.js';

type Settle = Exclude<Awaited<ReturnType<SubmitFunction>>, void>;

export function confirmed(settle: Settle = ({ update }) => update()): SubmitFunction {
	return guarded(({ submitter, formElement }) => async (opts) => {
		// Read before the reload, which may remove this row.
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
		if (details) details.open = false;
		announcer.say(said);
		if (result.type === 'redirect') return;

		// SvelteKit has moved focus to the body, and the pressed button may be gone.
		await tick();
		// One in a hidden language pane is connected, and cannot take the focus.
		const next = [summary, ...alike.slice(at + 1), ...alike.slice(0, at).reverse()].find(
			(candidate) => candidate?.getClientRects().length
		);
		if (next) return next.focus();
		const heading = document.querySelector<HTMLElement>('main h1');
		if (!heading) return;
		heading.tabIndex = -1;
		heading.focus({ preventScroll: true });
	});
}
