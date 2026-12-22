import { SCOPES, type Scope } from '#lib/scopes.ts';
import { m } from '#lib/paraglide/messages.js';
import { listOperations } from '#lib/server/ops/index.ts';

const SENTENCE: Partial<Record<Scope, () => string>> = {
	'activity:read': m.admin_api_client_scope_activity,
	'facts:write': m.admin_api_client_scope_facts
};

export function scopeCoverage(): Record<Scope, string> {
	const operations = listOperations();

	return Object.fromEntries(
		SCOPES.map((scope) => [
			scope,
			SENTENCE[scope]?.() ??
				operations
					.filter((operation) => operation.scope === scope || operation.strongScope === scope)
					.map((operation) => operation.title)
					.join(', ')
		])
	) as Record<Scope, string>;
}
