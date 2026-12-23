export const SCOPES = [
	'content:read',
	'content:write',
	'content:publish',
	'activity:read',
	'facts:write',
	'insights:read'
] as const;
export type Scope = (typeof SCOPES)[number];

export const STRONG_SCOPES: readonly Scope[] = ['content:publish'];

export function isScope(value: string): value is Scope {
	return (SCOPES as readonly string[]).includes(value);
}
