import { DrizzleQueryError } from 'drizzle-orm';

/** Leaves out the message: drizzle's and Postgres' messages quote the values sent. */
export function unknownFault(caught: unknown): { name: string; code?: string; query?: string } {
	if (!(caught instanceof Error)) return { name: typeof caught };
	const code = errorCode(caught) ?? errorCode(caught.cause);
	if (caught instanceof DrizzleQueryError)
		return { name: 'DrizzleQueryError', code, query: caught.query };
	return { name: caught.name, code };
}

function errorCode(value: unknown): string | undefined {
	const code = (value as { code?: unknown } | null | undefined)?.code;
	return typeof code === 'string' ? code : undefined;
}

/** For the log. A failed query's message holds its parameters, which can name a person. */
export function faultFields(caught: unknown): Record<string, string | undefined> {
	if (caught instanceof DrizzleQueryError) return unknownFault(caught);
	return { message: caught instanceof Error ? caught.message : String(caught) };
}
