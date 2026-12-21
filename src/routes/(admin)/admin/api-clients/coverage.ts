import { SCOPES, type Scope } from '#lib/scopes.ts';
import { m } from '#lib/paraglide/messages.js';
import { listOperations } from '#lib/server/ops/index.ts';

/** What a scope grants, as the person granting it reads it. */
export type ScopeCoverage = {
	/** One sentence in the console's language, naming the content types. */
	summary: string;
	/** The operations' own titles, for whoever wires the client up. */
	operations: string[];
};

const SENTENCE: Partial<Record<Scope, () => string>> = {
	'activity:read': m.admin_api_client_scope_activity,
	'facts:write': m.admin_api_client_scope_facts
};

const VERB: Partial<Record<Scope, (input: { types: string }) => string>> = {
	'content:read': m.admin_api_client_scope_reads,
	'content:write': m.admin_api_client_scope_writes,
	'content:publish': m.admin_api_client_scope_publishes
};

/**
 * An operation's content type by its name's first segment, which is the
 * permanent operation name's (`controls.update`), so the map follows the names
 * rather than a list kept beside them. A segment this map does not know yet
 * reads as itself rather than disappearing from the sentence.
 */
const TYPE: Record<string, () => string> = {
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

/**
 * What each scope covers, so the box that grants a scope says what it grants:
 * the content types in a sentence, and the operations by title behind it.
 * `content:publish` covers the operations that name it as their strong scope:
 * those are the calls that would wait for a person's confirmation if an agent
 * made them. The activity feed and facts are no operations, so their scopes
 * say it in a sentence of their own.
 */
export function scopeCoverage(): Record<Scope, ScopeCoverage> {
	const operations = listOperations();

	return Object.fromEntries(
		SCOPES.map((scope) => {
			const covered = operations.filter(
				(operation) => operation.scope === scope || operation.strongScope === scope
			);
			const segments = [...new Set(covered.map((operation) => operation.name.split('.')[0]!))];
			const types = segments.map((segment) => TYPE[segment]?.() ?? segment).join(', ');
			const sentence = SENTENCE[scope]?.() ?? (types ? VERB[scope]?.({ types }) : undefined);

			return [
				scope,
				{
					summary: sentence ?? m.admin_api_client_scope_nothing(),
					operations: covered.map((operation) => operation.title)
				}
			];
		})
	) as Record<Scope, ScopeCoverage>;
}
