import type { SubmitFunction } from '$app/forms';

let busy = $state(false);
let pressed = $state<HTMLElement | null>(null);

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

// One submit at a time, page-wide: a form sent before the last save's data has reloaded carries a
// stale version, and the first result then replaces its refusal, so nobody sees it.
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

		if (cancelled) {
			release();
			return;
		}

		return async (opts) => {
			try {
				if (settle) await settle(opts);
				else await opts.update();
			} finally {
				release();
			}
		};
	};
}

export const guardSubmit: SubmitFunction = guarded();
