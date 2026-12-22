import { error, fail, type ActionFailure, type RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import type { AdminActionFailure } from '../../admin/actions';
import { readForm } from '../../http/read-form';
import { clientIp } from '../../http/client-ip';
import type { AnyOperation, Operation } from '../define';
import { OpError, type OpErrorReason } from '../errors';
import { runOperation } from '../run';

const CONSOLE_REASON: Partial<Record<OpErrorReason, string>> = {
	too_long: 'too-long',
	nul: 'nul'
};

export function formFailure(
	cause: unknown,
	fallbackField: string
): ActionFailure<AdminActionFailure> {
	if (!(cause instanceof OpError)) throw cause;

	switch (cause.code) {
		case 'invalid':
			// The form's input is named `evidence`, not `evidence.0`.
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
			throw cause;
	}
}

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
	read: (form: FormData, event: AdminEvent) => unknown | Promise<unknown>;
	onSuccess?: (result: unknown, event: AdminEvent) => void;
	onNotFound?: (event: AdminEvent) => void;
	onFailure?: (
		cause: OpError,
		event: AdminEvent,
		input: unknown
	) => ActionFailure<AdminActionFailure> | void;
	fallbackField: string;
}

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
