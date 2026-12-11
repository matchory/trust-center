import type { SubmitFunction } from '$app/forms';

let busy = $state(false);

/**
 * Whether a guarded form is between its submit and the end of its page reload.
 * `Button` reads it, so every submit button on the page is disabled for that
 * time and a person sees why a second click does nothing.
 */
export const submitGuard = {
	get busy() {
		return busy;
	}
};

/**
 * One submit at a time on a page whose forms carry the record's version
 * (`expectedUpdatedAt`): `use:enhance={guardSubmit}`.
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
 * same version. The `cancel()` is the guarantee and the disabled buttons are
 * how it is conveyed: a submit that reaches here while another is in flight
 * (a control that is not a `Button`) is dropped rather than sent stale.
 *
 * `data-submitting` on the root element is the same state for something that
 * cannot read a rune: the e2e helper `submitAndWait` waits for it to go.
 */
export const guardSubmit: SubmitFunction = ({ cancel }) => {
	if (busy) {
		cancel();
		return;
	}

	busy = true;
	document.documentElement.dataset.submitting = '';

	return async ({ update }) => {
		try {
			await update();
		} finally {
			// Whatever the answer was: a refused or failed save has to leave the
			// page usable, or the person cannot correct and resend it.
			busy = false;
			delete document.documentElement.dataset.submitting;
		}
	};
};
