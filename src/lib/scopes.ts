/**
 * What a service principal may be granted. Only scopes something answers to: a
 * scope with nothing behind it would be a checkbox that grants nothing. The
 * `content` ones are the operations'; `activity:read` and `facts:write` each
 * open an endpoint of their own (`rest/client-endpoint.ts`).
 * Shared with the console, so nothing here imports server code.
 */
export const SCOPES = [
	'content:read',
	'content:write',
	'content:publish',
	'activity:read',
	'facts:write'
] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * Scopes that are never an operation's plain scope: they cover what would
 * wait for a person's confirmation if an agent did it, and are granted
 * deliberately.
 */
export const STRONG_SCOPES: readonly Scope[] = ['content:publish'];

export function isScope(value: string): value is Scope {
	return (SCOPES as readonly string[]).includes(value);
}
