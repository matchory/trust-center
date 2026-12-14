import { error, fail, type ActionFailure, type RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import type { AdminActionFailure } from '../../admin/actions';
import { clientIp } from '../../http/client-ip';
import type { AnyOperation, Operation } from '../define';
import { OpError, type OpErrorReason } from '../errors';
import { runOperation } from '../run';

/**
 * An input's refusal reason as the console's pages name it in `message`, for
 * the reasons a page words. A list past its bound (`too_many`) is not one yet,
 * so it stays the field's plain refusal, as before reasons existed.
 */
const CONSOLE_REASON: Partial<Record<OpErrorReason, string>> = {
	too_long: 'too-long',
	nul: 'nul'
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
	return (await runOperation(
		op,
		{ kind: 'staff', staffId: event.locals.staff!.id, via: { kind: 'console' } },
		input,
		{ locale: event.locals.locale, ip: clientIp(event) ?? undefined }
	)) as z.infer<O>;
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
	fallbackField: string;
}

/**
 * A console form action over an operation: the person signed in to the
 * console is the actor, and the operation's checks, transaction and audit
 * event are the ones MCP's tool runs (operations spec §Transports).
 */
export function formAction(op: AnyOperation, opts: FormActionOptions) {
	return async (event: AdminEvent) => {
		const form = await event.request.formData();
		let result: unknown;
		const input = await opts.read(form, event);
		try {
			result = await runConsoleOperation(event, op, input);
		} catch (cause) {
			if (opts.onNotFound && cause instanceof OpError && cause.code === 'not_found') {
				opts.onNotFound(event);
				return { saved: true };
			}
			if (opts.onFailure && cause instanceof OpError) {
				const failure = opts.onFailure(cause, event, input);
				if (failure) return failure;
			}
			return formFailure(cause, opts.fallbackField);
		}
		opts.onSuccess?.(result, event);
		return { saved: true };
	};
}
