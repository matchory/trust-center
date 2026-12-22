import { fail, isHttpError } from '@sveltejs/kit';
import type { AdminActionFailure } from '../../src/lib/server/admin/actions';
import { describe, expect, it, vi } from 'vitest';
import {
	changedIn,
	formAction,
	formFailure,
	saveAction,
	translationsFromForm,
	versionAfter
} from '../../src/lib/server/ops/adapters/form';
import { OpError } from '../../src/lib/server/ops/errors';

// The runner needs a database; mapping what it throws does not.
const refusal = vi.hoisted(() => ({ cause: undefined as unknown }));
vi.mock('../../src/lib/server/ops/run', () => ({
	runOperation: async (_op: unknown, _actor: unknown, input: unknown) => {
		if (refusal.cause) throw refusal.cause;
		return { ran: input };
	}
}));
vi.mock('../../src/lib/server/db/instance', () => ({
	getDb: () => ({ transaction: (run: (tx: unknown) => Promise<unknown>) => run({}) })
}));

function thrown(fn: () => unknown): unknown {
	try {
		fn();
	} catch (error) {
		return error;
	}
	throw new Error('expected a throw');
}

describe('formFailure maps each OpError code to the console’s failure shape', () => {
	it('invalid → 400 naming the top-level field, and the locale for a translation', () => {
		expect(formFailure(new OpError('invalid', { field: 'evidence.0' }), 'slug')).toMatchObject({
			status: 400,
			data: { field: 'evidence' }
		});
		expect(
			formFailure(new OpError('invalid', { field: 'title', locale: 'de' }), 'slug')
		).toMatchObject({ status: 400, data: { field: 'title', locale: 'de' } });
		expect(formFailure(new OpError('invalid'), 'slug')).toMatchObject({
			status: 400,
			data: { field: 'slug' }
		});
	});

	it('an invalid input’s reason → the message the pages word, and none for another', () => {
		for (const [reason, message] of [
			['too_long', 'too-long'],
			['too_many', 'too-many'],
			['nul', 'nul'],
			['not_removable', 'not-removable']
		] as const) {
			expect(
				formFailure(new OpError('invalid', { field: 'rows.3.question', reason }), 'file')
			).toMatchObject({ status: 400, data: { field: 'rows', message } });
		}
		expect(formFailure(new OpError('invalid', { field: 'slug' }), 'slug').data).not.toHaveProperty(
			'message'
		);
	});

	it('conflict on a value → 409 duplicate; on expectedUpdatedAt → 409 stale', () => {
		expect(formFailure(new OpError('conflict', { field: 'slug' }), 'slug')).toMatchObject({
			status: 409,
			data: { field: 'slug', message: 'duplicate' }
		});
		expect(
			formFailure(new OpError('conflict', { field: 'expectedUpdatedAt', reason: 'stale' }), 'slug')
		).toMatchObject({ status: 409, data: { field: 'expectedUpdatedAt', message: 'stale' } });
	});

	it('not_found → 404 and forbidden → 403, as errors', () => {
		const missing = thrown(() => formFailure(new OpError('not_found'), 'slug'));
		expect(isHttpError(missing) && missing.status).toBe(404);
		const refused = thrown(() => formFailure(new OpError('forbidden'), 'slug'));
		expect(isHttpError(refused) && refused.status).toBe(403);
	});

	it('precondition → 409 naming it', () => {
		expect(formFailure(new OpError('precondition', { field: 'status' }), 'slug')).toMatchObject({
			status: 409,
			data: { field: 'status', message: 'precondition' }
		});
	});

	it('anything that is not an OpError is rethrown untouched', () => {
		const fault = new Error('connection refused');
		expect(thrown(() => formFailure(fault, 'slug'))).toBe(fault);
	});
});

describe('translationsFromForm', () => {
	it('reads field.locale inputs for the given locales into the operation’s shape', () => {
		const form = new FormData();
		form.set('title.de', 'Verschlüsselung');
		form.set('description.de', '');
		form.set('title.en', 'Encryption');
		form.set('title.fr', 'Chiffrement');

		expect(translationsFromForm(form, ['de', 'en'], ['title', 'description'])).toEqual({
			de: { title: 'Verschlüsselung', description: '' },
			en: { title: 'Encryption' }
		});
	});
});

describe('formAction onFailure', () => {
	const request = () => new Request('http://localhost/', { method: 'POST', body: new FormData() });
	const event = () =>
		({
			request: request(),
			locals: { staff: { id: 'staff' }, locale: 'en' },
			getClientAddress: () => '127.0.0.1',
			params: {}
		}) as never;

	it('onFailure’s failure replaces the default mapping', async () => {
		refusal.cause = new OpError('invalid', { field: 'name', locale: 'de' });
		const action = formAction({} as never, {
			read: () => ({ id: 'row' }),
			fallbackField: 'id',
			onFailure: (cause, _event, input) =>
				cause.field === 'name'
					? fail<AdminActionFailure>(400, {
							field: `name.${(input as { id: string }).id}`,
							locale: cause.locale
						})
					: undefined
		});
		expect(await action(event())).toMatchObject({
			status: 400,
			data: { field: 'name.row', locale: 'de' }
		});
	});

	it('a hook that returns nothing leaves the default mapping', async () => {
		refusal.cause = new OpError('conflict', { field: 'slug' });
		const action = formAction({} as never, {
			read: () => ({}),
			fallbackField: 'id',
			onFailure: () => {}
		});
		expect(await action(event())).toMatchObject({
			status: 409,
			data: { field: 'slug', message: 'duplicate' }
		});
	});
});

describe('saveAction', () => {
	const event = () =>
		({
			request: new Request('http://localhost/', { method: 'POST', body: new FormData() }),
			locals: { staff: { id: 'staff' }, locale: 'en' },
			getClientAddress: () => '127.0.0.1',
			params: {}
		}) as never;
	const step = (input: (previous: unknown) => unknown) => ({ op: {} as never, input });

	it('answers saved, handing every step’s output to onSuccess and to the next step', async () => {
		refusal.cause = undefined;
		const onSuccess = vi.fn();
		const action = saveAction({
			steps: () => [step(() => 'first'), step((previous) => ({ after: previous }))],
			onSuccess,
			fallbackField: 'slug'
		});
		expect(await action(event())).toEqual({ saved: true });
		expect(onSuccess.mock.calls[0]![0]).toEqual([
			{ ran: 'first' },
			{ ran: { after: { ran: 'first' } } }
		]);
	});

	it('is saved with no steps: nothing changed is no failure', async () => {
		refusal.cause = new OpError('forbidden');
		expect(await saveAction({ steps: () => [], fallbackField: 'slug' })(event())).toEqual({
			saved: true
		});
	});

	it('fails as formAction does: the page’s own reading first, then the default', async () => {
		const onSuccess = vi.fn();
		const action = saveAction({
			steps: () => [step(() => null)],
			onSuccess,
			onFailure: (cause) =>
				cause.field === 'title' ? fail<AdminActionFailure>(400, { field: 'mine' }) : undefined,
			fallbackField: 'slug'
		});
		refusal.cause = new OpError('invalid', { field: 'title' });
		expect(await action(event())).toMatchObject({ status: 400, data: { field: 'mine' } });
		refusal.cause = new OpError('invalid');
		expect(await action(event())).toMatchObject({ status: 400, data: { field: 'slug' } });
		expect(onSuccess).not.toHaveBeenCalled();
	});

	it('rethrows a fault, never answering it as a refusal', async () => {
		refusal.cause = new Error('connection lost');
		const action = saveAction({ steps: () => [step(() => null)], fallbackField: 'slug' });
		await expect(action(event())).rejects.toThrow('connection lost');
	});
});

describe('what a save writes', () => {
	const form = (...entries: [string, string][]) => {
		const data = new FormData();
		for (const [name, value] of entries) data.append(name, value);
		return data;
	};

	it('is what the save bar names as changed, and everything where it names nothing', () => {
		const changed = changedIn(form(['_changed', 'slug']));
		expect(changed((name) => name === 'slug')).toBe(true);
		expect(changed((name) => name === 'title.de')).toBe(false);
		expect(changedIn(form())(() => false)).toBe(true);
	});

	it('goes against the version the step before left, or the one the page loaded', () => {
		const loaded = form(['expectedUpdatedAt', '2026-01-01T00:00:00.000Z']);
		expect(versionAfter(null, loaded)).toBe('2026-01-01T00:00:00.000Z');
		expect(versionAfter({ updatedAt: '2026-01-02T00:00:00.000Z' }, loaded)).toBe(
			'2026-01-02T00:00:00.000Z'
		);
	});
});
