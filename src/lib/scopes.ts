/**
 * What a service principal may be granted. Only the scopes that have
 * operations: a scope with nothing in it would be a checkbox that grants
 * nothing, so later deliveries add theirs with the operations that need them.
 * Shared with the console, so nothing here imports server code.
 */
export const SCOPES = ['content:read', 'content:write', 'content:publish'] as const;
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
