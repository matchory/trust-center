import { error, fail, redirect, type ActionFailure, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AppPath, ListPath, PagePath } from '#lib/page-path.ts';
import type { z } from 'zod';
import { typedValues, type AdminActionFailure } from '../../admin/actions';
import { getDb } from '../../db/instance';
import { readForm } from '../../http/read-form';
import { clientIp } from '../../http/client-ip';
import { discardObjects, getStorage } from '../../storage';
import type { AnyOperation, Operation } from '../define';
import { OpError, type OpErrorReason } from '../errors';
import { runOperation } from '../run';

const CONSOLE_REASON: Partial<Record<OpErrorReason, string>> = {
	too_long: 'too-long',
	too_many: 'too-many',
	nul: 'nul',
	not_removable: 'not-removable'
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
				...(cause.locale !== undefined && { locale: cause.locale }),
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

const consoleActor = (event: Pick<RequestEvent, 'locals'>) => ({
	kind: 'staff' as const,
	staffId: event.locals.staff!.id,
	via: { kind: 'console' as const }
});

type AdminEvent = Pick<RequestEvent, 'request' | 'locals' | 'getClientAddress' | 'params'>;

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
	read: (form: FormData, event: AdminEvent) => unknown | Promise<unknown>;
	onSuccess?: (result: unknown, event: AdminEvent) => void;
	onNotFound?: (event: AdminEvent) => void;
	onFailure?: (
		cause: OpError,
		event: AdminEvent,
		input: unknown
	) => ActionFailure<AdminActionFailure> | void;
	echo?: boolean;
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

/** `key` names the row both in the route and in the operation's input. */
export const removeTranslationAction = (
	op: AnyOperation,
	key: 'id' | 'versionId' = 'id',
	onFailure?: FormActionOptions['onFailure']
) =>
	formAction(op, {
		read: (form, event) => ({
			[key]: event.params[key],
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			locale: form.get('locale')
		}),
		onFailure,
		fallbackField: 'locale'
	});

export const textOrNull = (value: FormDataEntryValue | null): string | null =>
	String(value ?? '').trim() || null;

export const numberOrNull = (value: FormDataEntryValue | null): number | null => {
	const text = textOrNull(value);
	return text === null ? null : Number(text);
};

/** `previous` is the last step's output: its `updatedAt` is the version this step sends. */
export interface SaveStep {
	op: AnyOperation;
	input: (previous: unknown) => unknown;
}

/** For a step's input: the version the step before left, or for the first the page's. */
export const versionAfter = (previous: unknown, form: FormData) =>
	(previous as { updatedAt: string } | null)?.updatedAt ?? form.get('expectedUpdatedAt');

/** Whether an input that matches has changed. Without JavaScript the form names none: then all. */
export function changedIn(form: FormData): (matches: (name: string) => boolean) => boolean {
	const names = form.getAll('_changed').map(String);
	return (matches) => names.length === 0 || names.some(matches);
}

/** Objects a step discards are deleted only after the outer commit: a rollback must keep them. */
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

interface SaveActionOptions<R extends object> {
	steps: (form: FormData, event: AdminEvent) => SaveStep[] | Promise<SaveStep[]>;
	onSuccess?: (results: unknown[], event: AdminEvent) => void;
	/** What the page is told beside that it is saved. */
	answer?: (form: FormData) => Promise<R>;
	onFailure?: (cause: OpError, event: AdminEvent) => ActionFailure<AdminActionFailure> | void;
	fallbackField: string;
}

export function saveAction<R extends object = object>(opts: SaveActionOptions<R>) {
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
		return { saved: true as const, ...((await opts.answer?.(form)) as R) };
	};
}

const toPath = (path: AppPath, event: AdminEvent) =>
	redirect(303, localizePath(path, event.locals.locale));

/** For a delete: one already gone ends where a delete does. */
export const landOn = (path: PagePath) =>
	({
		onSuccess: (_result, event) => toPath(path, event),
		onNotFound: (event) => toPath(path, event)
	}) satisfies Partial<FormActionOptions>;

export const openCreated =
	(path: ListPath): NonNullable<FormActionOptions['onSuccess']> =>
	(result, event) =>
		toPath(`${path}/${(result as { id: string }).id}`, event);

export function expectedOrderFrom(form: FormData, name = 'expectedOrder'): string[] | undefined {
	const ids = form.getAll(name).map(String);
	return ids.length > 0 ? ids : undefined;
}

export const staleOrder =
	(field: string) =>
	(cause: OpError): ActionFailure<AdminActionFailure> | void => {
		if (cause.code === 'conflict' && cause.field === 'expectedOrder') {
			return fail<AdminActionFailure>(409, { field, message: 'precondition' });
		}
	};

export const reorderOptions = (parentField?: string) =>
	({
		read: (form) => ({
			...(parentField && { [parentField]: form.get(parentField) }),
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	}) satisfies FormActionOptions;
