import { SCOPES, type Scope } from '#lib/scopes.ts';
import { m } from '#lib/paraglide/messages.js';
import { listOperations } from '#lib/server/ops/index.ts';

const SENTENCE: Partial<Record<Scope, () => string>> = {
	'activity:read': m.admin_api_client_scope_activity,
	'facts:write': m.admin_api_client_scope_facts
};

/**
 * The operations each scope covers, by the title a person reads, so the box that
 * grants a scope says what it grants. `content:publish` lists the operations
 * that name it as their strong scope: those are the calls that would wait for a
 * person's confirmation if an agent made them. The activity feed and facts are
 * no operations, so their scopes say it in a sentence.
 */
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
