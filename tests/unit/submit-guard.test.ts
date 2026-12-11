import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guarded, guardSubmit, submitGuard } from '../../src/lib/admin/submit-guard.svelte';

type Input = Parameters<typeof guardSubmit>[0];
type Settle = Exclude<Awaited<ReturnType<typeof guardSubmit>>, void>;

// The suite runs in Node: the guard only ever touches the root element's
// dataset, so that is all the stand-in carries.
const root = { dataset: {} as Record<string, string> };

/**
 * One form's submit, as `use:enhance` hands it over: `cancel` and the button
 * that sent it are all the guard reads.
 */
async function submit(guard = guardSubmit, submitter: object | null = null) {
	const cancel = vi.fn();
	const settle = (await guard({ cancel, submitter } as unknown as Input)) as Settle | void;
	return { cancel, settle };
}

/** The action's answer arriving, with an `update()` the test resolves itself. */
function answer(settle: Settle, update: () => Promise<void>) {
	return settle({ update } as unknown as Parameters<Settle>[0]);
}

describe('guardSubmit', () => {
	beforeEach(() => {
		root.dataset = {};
		vi.stubGlobal('document', { documentElement: root });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('is busy from the submit until the page has reloaded, not until the response', async () => {
		const first = await submit();

		expect(first.cancel).not.toHaveBeenCalled();
		expect(submitGuard.busy).toBe(true);
		expect('submitting' in root.dataset).toBe(true);

		let reloaded!: () => void;
		const settled = answer(
			first.settle!,
			() => new Promise<void>((resolve) => (reloaded = resolve))
		);

		// The response is in, the data reload is not: the page still shows the
		// version the save just replaced.
		expect(submitGuard.busy).toBe(true);
		expect('submitting' in root.dataset).toBe(true);

		reloaded();
		await settled;

		expect(submitGuard.busy).toBe(false);
		expect('submitting' in root.dataset).toBe(false);
	});

	it('cancels a second submit while the first is in flight, and leaves the first in flight', async () => {
		const first = await submit();
		const second = await submit();

		expect(second.cancel).toHaveBeenCalledOnce();
		expect(second.settle).toBeUndefined();
		expect(first.cancel).not.toHaveBeenCalled();
		expect(submitGuard.busy).toBe(true);

		await answer(first.settle!, async () => {});
		expect(submitGuard.busy).toBe(false);
	});

	it('admits the next submit once the first has settled', async () => {
		await answer((await submit()).settle!, async () => {});

		const next = await submit();
		expect(next.cancel).not.toHaveBeenCalled();
		expect(submitGuard.busy).toBe(true);

		await answer(next.settle!, async () => {});
	});

	it('releases when applying the result throws, so a failed save cannot lock the page', async () => {
		const first = await submit();
		expect(submitGuard.busy).toBe(true);

		await expect(
			answer(first.settle!, async () => {
				throw new Error('reload failed');
			})
		).rejects.toThrow('reload failed');

		expect(submitGuard.busy).toBe(false);
		expect('submitting' in root.dataset).toBe(false);
	});

	// `Button` shows the pressed one busy and holds every other: which is which
	// comes from the submit event's `submitter`, and both end together.
	it('names the button that was pressed until the submit settles', async () => {
		const button = {};
		const first = await submit(guardSubmit, button);

		expect(submitGuard.pressed).toBe(button);

		// A second press elsewhere is refused and does not take the busy mark.
		await submit(guardSubmit, {});
		expect(submitGuard.pressed).toBe(button);

		await answer(first.settle!, async () => {});
		expect(submitGuard.pressed).toBeNull();
	});
});

describe('guarded', () => {
	beforeEach(() => {
		root.dataset = {};
		vi.stubGlobal('document', { documentElement: root });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('runs a form’s own callback inside the guard, and holds the page until its settle ends', async () => {
		const steps: string[] = [];
		const guard = guarded(() => {
			steps.push('submit');
			return async ({ update }) => {
				await update();
				steps.push('settled');
			};
		});

		const first = await submit(guard);
		expect(steps).toEqual(['submit']);
		expect(submitGuard.busy).toBe(true);

		// A second submit is cancelled before the callback runs again.
		const second = await submit(guard);
		expect(second.cancel).toHaveBeenCalledOnce();
		expect(steps).toEqual(['submit']);

		let reloaded!: () => void;
		const settled = answer(
			first.settle!,
			() => new Promise<void>((resolve) => (reloaded = resolve))
		);
		expect(submitGuard.busy).toBe(true);

		reloaded();
		await settled;
		expect(steps).toEqual(['submit', 'settled']);
		expect(submitGuard.busy).toBe(false);
		expect('submitting' in root.dataset).toBe(false);
	});

	it('calls update itself when the callback returns no settle', async () => {
		const update = vi.fn(async () => {});
		const first = await submit(guarded(() => {}));

		await answer(first.settle!, update);
		expect(update).toHaveBeenCalledOnce();
		expect(submitGuard.busy).toBe(false);
	});

	it('releases when the callback cancels its own submit', async () => {
		const first = await submit(guarded(({ cancel }) => cancel()));

		expect(first.cancel).toHaveBeenCalledOnce();
		expect(first.settle).toBeUndefined();
		expect(submitGuard.busy).toBe(false);
		expect(submitGuard.pressed).toBeNull();
		expect('submitting' in root.dataset).toBe(false);
	});

	it('releases when the callback’s settle throws', async () => {
		const first = await submit(
			guarded(() => async () => {
				throw new Error('settle failed');
			})
		);

		await expect(answer(first.settle!, async () => {})).rejects.toThrow('settle failed');
		expect(submitGuard.busy).toBe(false);
	});
});
