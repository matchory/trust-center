import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardSubmit, submitGuard } from '../../src/lib/admin/submit-guard.svelte';

type Submit = Parameters<typeof guardSubmit>[0];
type Settle = Exclude<Awaited<ReturnType<typeof guardSubmit>>, void>;

// The suite runs in Node: the guard only ever touches the root element's
// dataset, so that is all the stand-in carries.
const root = { dataset: {} as Record<string, string> };

/** One form's submit, as `use:enhance` hands it over: only `cancel` is read. */
function submit() {
	const cancel = vi.fn();
	const settle = guardSubmit({ cancel } as unknown as Submit) as Settle | void;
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
		const first = submit();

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
		const first = submit();
		const second = submit();

		expect(second.cancel).toHaveBeenCalledOnce();
		expect(second.settle).toBeUndefined();
		expect(first.cancel).not.toHaveBeenCalled();
		expect(submitGuard.busy).toBe(true);

		await answer(first.settle!, async () => {});
		expect(submitGuard.busy).toBe(false);
	});

	it('admits the next submit once the first has settled', async () => {
		await answer(submit().settle!, async () => {});

		const next = submit();
		expect(next.cancel).not.toHaveBeenCalled();
		expect(submitGuard.busy).toBe(true);

		await answer(next.settle!, async () => {});
	});

	it('releases when applying the result throws, so a failed save cannot lock the page', async () => {
		const first = submit();
		expect(submitGuard.busy).toBe(true);

		await expect(
			answer(first.settle!, async () => {
				throw new Error('reload failed');
			})
		).rejects.toThrow('reload failed');

		expect(submitGuard.busy).toBe(false);
		expect('submitting' in root.dataset).toBe(false);
	});
});
