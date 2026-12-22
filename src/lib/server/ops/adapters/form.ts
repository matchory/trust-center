import { error, fail, type ActionFailure, type RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import { typedValues, type AdminActionFailure } from '../../admin/actions';
import { getDb } from '../../db/instance';
import { readForm } from '../../http/read-form';
import { clientIp } from '../../http/client-ip';
import { discardObjects, getStorage } from '../../storage';
import type { AnyOperation, Operation } from '../define';
import { OpError, type OpErrorReason } from '../errors';
import { runOperation } from '../run';

/**
 * An input's refusal reason as the console's pages name it in `message`, for
 * the reasons a page words. A stale version is a conflict, not an input's
 * refusal, so it has no entry here.
 */
const CONSOLE_REASON: Partial<Record<OpErrorReason, string>> = {
	too_long: 'too-long',
	// A list past its bound: posture's home page past its six places.
	too_many: 'too-many',
	nul: 'nul',
	not_removable: 'not-removable'
};

/**
 * An operation's failure, as the console has always said it (operations spec
 * §Transports): pages read `form.field`, `form.locale` and `form.message`, so
 * moving an editor onto operations changes none of them. Anything that is not
 * an `OpError` is a fault and is rethrown as one.
 */
export function formFailure(
	cause: unknown,
	fallbackField: string
): ActionFailure<AdminActionFailure> {
	if (!(cause instanceof OpError)) throw cause;

	switch (cause.code) {
		case 'invalid':
			// The top-level field, as `invalidFail` reports a Zod path: the form's
			// input is named `evidence`, not `evidence.0`.
			return fail<AdminActionFailure>(400, {
				field: cause.field?.split('.')[0] || fallbackField,
				...(cause.locale !== undefined && { locale: cause.locale }),
				...(cause.reason &&
					CONSOLE_REASON[cause.reason] && { message: CONSOLE_REASON[cause.reason] })
			});
		case 'conflict': {
			const field = cause.field ?? fallbackField;
			return fail<AdminActionFailure>(409, {
				field,
				message: field === 'expectedUpdatedAt' ? 'stale' : 'duplicate'
			});
		}
		case 'precondition':
			return fail<AdminActionFailure>(409, {
				field: cause.field ?? fallbackField,
				message: 'precondition'
			});
		case 'not_found':
			error(404, 'Not found');
		case 'forbidden':
			error(403, 'Forbidden');
		case 'confirmation_required':
			// A console call is the person acting, so the runner never asks it
			// to confirm; reaching here is a bug, and it says so as a fault.
			throw cause;
	}
}

/**
 * The console's `field.locale` inputs as an operation's `translations`
 * record, for the enabled locales. A field the form did not send is left
 * out; the operation applies the console's rules to what is there.
 */
export function translationsFromForm(
	form: FormData,
	locales: readonly string[],
	fields: readonly string[]
): Record<string, Record<string, string>> {
	const translations: Record<string, Record<string, string>> = {};
	for (const locale of locales) {
		for (const field of fields) {
			const value = form.get(`${field}.${locale}`);
			if (value === null) continue;
			(translations[locale] ??= {})[field] = String(value);
		}
	}
	return translations;
}

/**
 * A translated field refused on `translations.<locale>.<field>`, which the
 * default mapping answers as `translations`, a field no page shows. Named as
 * the field and its locale, with the reason as pages word it, so the refusal
 * arrives under its own language. Nothing for any other refusal.
 */
export function translationFailure(cause: OpError): ActionFailure<AdminActionFailure> | void {
	if (cause.code !== 'invalid' || !cause.field) return;
	const [top, locale, field] = cause.field.split('.');
	if (top !== 'translations' || !locale || !field) return;
	return fail<AdminActionFailure>(400, {
		field,
		locale,
		...(cause.reason && CONSOLE_REASON[cause.reason] && { message: CONSOLE_REASON[cause.reason] })
	});
}

/** The person signed in to the console, as the actor of what a page runs. */
const consoleActor = (event: Pick<RequestEvent, 'locals'>) => ({
	kind: 'staff' as const,
	staffId: event.locals.staff!.id,
	via: { kind: 'console' as const }
});

type AdminEvent = Pick<RequestEvent, 'request' | 'locals' | 'getClientAddress' | 'params'>;

/**
 * An operation run by the person signed in to the console, as `formAction`
 * runs it, for a page that reads through one or takes what a form cannot
 * carry. The output is the operation's own type: the runner returns it as it
 * comes from `run`.
 */
export async function runConsoleOperation<I extends z.ZodType, O extends z.ZodType, C>(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	op: Operation<I, O, C>,
	input: unknown
): Promise<z.infer<O>> {
	return (await runOperation(op, consoleActor(event), input, {
		locale: event.locals.locale,
		ip: clientIp(event) ?? undefined
	})) as z.infer<O>;
}

interface FormActionOptions {
	/**
	 * The operation's input, from the submitted form and the route. It may
	 * read, and refuse with `error()`, where the route asks something the
	 * operation's input does not carry, such as whether a version is one of
	 * the route's agreement.
	 */
	read: (form: FormData, event: AdminEvent) => unknown | Promise<unknown>;
	/** After a success: a redirect, typically. Without one the action answers `{ saved: true }`. */
	onSuccess?: (result: unknown, event: AdminEvent) => void;
	/**
	 * A delete lands on the list whether or not the row was still there. A hook
	 * that returns instead of redirecting leaves the page where it is, as a
	 * success: the row is gone, which is what the person asked for.
	 */
	onNotFound?: (event: AdminEvent) => void;
	/**
	 * A failure the page reads differently from the default mapping, such as a
	 * refusal that renders under its own row of a list. Called before
	 * `formFailure`, with the input `read` returned; a failure it returns is
	 * answered as is, nothing returned leaves the default mapping to answer.
	 */
	onFailure?: (
		cause: OpError,
		event: AdminEvent,
		input: unknown
	) => ActionFailure<AdminActionFailure> | void;
	/** Hands the typed values back with a refusal, for a create form to show again. */
	echo?: boolean;
	fallbackField: string;
}

/**
 * A console form action over an operation: the person signed in to the
 * console is the actor, and the operation's checks, transaction and audit
 * event are the ones MCP's tool runs (operations spec §Transports).
 */
export function formAction(op: AnyOperation, opts: FormActionOptions) {
	return async (event: AdminEvent) => {
		const form = await readForm(event.request);
		let result: unknown;
		const input = await opts.read(form, event);
		try {
			result = await runConsoleOperation(event, op, input);
		} catch (cause) {
			if (opts.onNotFound && cause instanceof OpError && cause.code === 'not_found') {
				opts.onNotFound(event);
				return { saved: true };
			}
			let failure: ActionFailure<AdminActionFailure> | void = undefined;
			if (opts.onFailure && cause instanceof OpError) failure = opts.onFailure(cause, event, input);
			failure ??= formFailure(cause, opts.fallbackField);
			if (opts.echo) failure.data.values = typedValues(form);
			return failure;
		}
		opts.onSuccess?.(result, event);
		return { saved: true };
	};
}

/**
 * One operation of a console save. `input` receives the previous step's
 * output (null for the first) so it can carry that output's `updatedAt`
 * forward: each step moves the row's version, and the next one checks it.
 */
export interface SaveStep {
	op: AnyOperation;
	input: (previous: unknown) => unknown;
}

/**
 * Every step in one transaction, as the console's person: all or nothing, so
 * an editor's single save never leaves half of itself written. Each step's own
 * transaction is a savepoint inside this one. Objects a step discarded are
 * deleted only after the outer commit, since a rollback must keep them.
 */
export async function runConsoleOperations(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	steps: readonly SaveStep[]
): Promise<unknown[]> {
	if (steps.length === 0) return [];

	const actor = consoleActor(event);
	const discarded: string[] = [];
	const results = await getDb().transaction(async (tx) => {
		const outputs: unknown[] = [];
		let previous: unknown = null;
		for (const step of steps) {
			previous = await runOperation(step.op, actor, step.input(previous), {
				db: tx,
				discard: (keys) => {
					discarded.push(...keys);
				},
				locale: event.locals.locale,
				ip: clientIp(event) ?? undefined
			});
			outputs.push(previous);
		}
		return outputs;
	});
	if (discarded.length > 0) await discardObjects(getStorage(), discarded);
	return results;
}

interface SaveActionOptions {
	/** The steps this form's save runs, in order; none is a successful no-op. */
	steps: (form: FormData, event: AdminEvent) => SaveStep[] | Promise<SaveStep[]>;
	onSuccess?: (results: unknown[], event: AdminEvent) => void;
	/** As `formAction`'s: a refusal the page reads differently, or nothing for the default. */
	onFailure?: (cause: OpError, event: AdminEvent) => ActionFailure<AdminActionFailure> | void;
	fallbackField: string;
}

/** A console form action over `runConsoleOperations`, failing as `formAction` does. */
export function saveAction(opts: SaveActionOptions) {
	return async (event: AdminEvent) => {
		const form = await readForm(event.request);
		const steps = await opts.steps(form, event);
		let results: unknown[];
		try {
			results = await runConsoleOperations(event, steps);
		} catch (cause) {
			if (opts.onFailure && cause instanceof OpError) {
				const failure = opts.onFailure(cause, event);
				if (failure) return failure;
			}
			return formFailure(cause, opts.fallbackField);
		}
		opts.onSuccess?.(results, event);
		return { saved: true as const };
	};
}

/**
 * The order a console list loaded, as its `OrderedTable` posts it
 * (`expectedField`), for a reorder operation's `expectedOrder`: a tab that
 * missed somebody else's move is refused as stale instead of overwriting it.
 * Absent when nothing was posted, which only a hand-made request does.
 */
export function expectedOrderFrom(form: FormData, name = 'expectedOrder'): string[] | undefined {
	const ids = form.getAll(name).map(String);
	return ids.length > 0 ? ids : undefined;
}

/**
 * A reorder refused because the order changed since the page loaded, answered
 * as the list's own refusal (`field`, `precondition`): the list says the same
 * for a row added or removed meanwhile, and reloads the order as it stands.
 */
export const staleOrder =
	(field: string) =>
	(cause: OpError): ActionFailure<AdminActionFailure> | void => {
		if (cause.code === 'conflict' && cause.field === 'expectedOrder') {
			return fail<AdminActionFailure>(409, { field, message: 'precondition' });
		}
	};
