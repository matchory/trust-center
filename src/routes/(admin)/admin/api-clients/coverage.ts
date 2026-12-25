import { SCOPES, type Scope } from '#lib/scopes.ts';
import { m } from '#lib/paraglide/messages.js';
import { listOperations } from '#lib/server/ops/index.ts';

export type ScopeCoverage = {
	summary: string;
	operations: string[];
};

const TYPE: Record<string, () => string> = {
	access_groups: m.nav_groups,
	agreements: m.nav_agreements,
	answers: m.nav_faq,
	answer_categories: m.admin_api_client_type_answer_categories,
	certifications: m.nav_certifications,
	controls: m.nav_controls,
	control_groups: m.admin_control_groups,
	documents: m.nav_documents,
	document_categories: m.admin_api_client_type_document_categories,
	posture: m.nav_posture,
	subprocessors: m.nav_subprocessors,
	updates: m.nav_updates
};

function say(verb: (input: { types: string }) => string, types: readonly string[]): string {
	return types.length > 0
		? verb({ types: types.map((type) => TYPE[type]?.() ?? type).join(', ') })
		: '';
}

function summary(scope: Scope, operations: readonly string[]): string {
	const types = [...new Set(operations.map((name) => name.split('.')[0]!))];
	const deletes = (type: string) => operations.includes(`${type}.delete`);
	switch (scope) {
		case 'activity:read':
			return m.admin_api_client_scope_activity();
		case 'facts:write':
			return m.admin_api_client_scope_facts();
		case 'insights:read':
			return m.admin_api_client_scope_insights();
		case 'content:read':
			return say(m.admin_api_client_scope_reads, types);
		case 'content:write':
			return [
				say(m.admin_api_client_scope_writes, types.filter(deletes)),
				say(
					m.admin_api_client_scope_writes_only,
					types.filter((type) => !deletes(type))
				)
			].join(' ');
		case 'content:publish':
			return say(m.admin_api_client_scope_publishes, types);
	}
}

export function scopeCoverage(): Record<Scope, ScopeCoverage> {
	const operations = listOperations();

	return Object.fromEntries(
		SCOPES.map((scope) => {
			const covered = operations.filter(
				(operation) => operation.scope === scope || operation.strongScope === scope
			);
			return [
				scope,
				{
					summary: summary(
						scope,
						covered.map(({ name }) => name)
					),
					operations: covered.map((operation) => operation.title)
				}
			];
		})
	) as Record<Scope, ScopeCoverage>;
}
