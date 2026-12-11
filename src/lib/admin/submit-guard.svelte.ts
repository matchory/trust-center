import type { SubmitFunction } from '$app/forms';

let busy = $state(false);
let pressed = $state<HTMLElement | null>(null);

/**
 * Whether a guarded form is between its submit and the end of its page reload,
 * and which button sent it. `Button` reads both: the one pressed says it is
 * busy, every other submit button says it is unavailable, and neither changes
 * its look beyond that, so a fast save does not flash the page.
 */
export const submitGuard = {
	get busy() {
		return busy;
	},
	get pressed() {
		return pressed;
	}
};

function release() {
	busy = false;
	pressed = null;
	delete document.documentElement.dataset.submitting;
}

/**
 * One submit at a time on a console page: `use:enhance={guardSubmit}`, or
 * `use:enhance={guarded(callback)}` for a form with an enhance callback of its
 * own.
 *
 * A save's response is not its end. The page shows the new version only once
 * its data has been reloaded, a full round trip later, and a second form sent
 * in that window carries the old one. The server refuses it as stale, and the
 * first save's result, applied last, replaces `form`, so the refusal is never
 * shown: the second action did not happen and nothing says so. Holding the
 * second submit until `update()` has finished closes the window rather than
 * reporting on it.
 *
 * Page-wide rather than per form, because every form on such a page moves the
 * same version. The `cancel()` is the guarantee and `aria-disabled` on the
 * other buttons is how it is conveyed: a submit that reaches here while another
 * is in flight (a control that is not a `Button`) is dropped rather than sent
 * stale.
 *
 * A callback is run inside the guard, not instead of it: the guard decides
 * first whether the submit goes at all, and releases in `finally` whatever the
 * callback's own answer does, so a callback cannot keep the page locked or let
 * a second submit through.
 *
 * `data-submitting` on the root element is the same state for something that
 * cannot read a rune: the e2e helper `submitAndWait` waits for it to go.
 */
export function guarded(callback?: SubmitFunction): SubmitFunction {
	return async (input) => {
		if (busy) {
			input.cancel();
			return;
		}

		busy = true;
		pressed = input.submitter;
		document.documentElement.dataset.submitting = '';

		let cancelled = false;
		let settle;
		try {
			settle = await callback?.({
				...input,
				cancel: () => {
					cancelled = true;
					input.cancel();
				}
			});
		} catch (error) {
			release();
			throw error;
		}

		// A callback that cancels its own submit sends nothing, so there is
		// nothing to wait for.
		if (cancelled) {
			release();
			return;
		}

		return async (opts) => {
			try {
				if (settle) await settle(opts);
				else await opts.update();
			} finally {
				// Whatever the answer was: a refused or failed save has to leave the
				// page usable, or the person cannot correct and resend it.
				release();
			}
		};
	};
}

export const guardSubmit: SubmitFunction = guarded();
