import { SCOPES, type Scope } from '#lib/scopes.ts';
import { listOperations } from '#lib/server/ops/index.ts';

/**
 * The operations each scope covers, by the title a person reads, so the box that
 * grants a scope says what it grants. `content:publish` lists the operations
 * that name it as their strong scope: those are the calls that would wait for a
 * person's confirmation if an agent made them.
 */
export function scopeCoverage(): Record<Scope, string[]> {
	const operations = listOperations();

	return Object.fromEntries(
		SCOPES.map((scope) => [
			scope,
			operations
				.filter((operation) => operation.scope === scope || operation.strongScope === scope)
				.map((operation) => operation.title)
		])
	) as Record<Scope, string[]>;
}
