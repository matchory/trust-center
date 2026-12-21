import type { AnyOperation } from '../ops/define';

/**
 * Operation name to MCP tool name: the adapter's own binding list. A tool name
 * is permanent once a client has it, so the names are written out rather than
 * derived, and an operation with no entry here (`pending_actions.get` is the
 * first) is neither listed nor callable over MCP, however it is registered.
 */
export const MCP_TOOLS: Readonly<Record<string, string>> = {
	'controls.list': 'controls_list',
	'controls.get': 'controls_get',
	'controls.create': 'controls_create',
	'controls.update': 'controls_update',
	'controls.reorder': 'controls_reorder',
	'controls.set_translations': 'controls_set_translations',
	'controls.delete': 'controls_delete',
	'control_groups.list': 'control_groups_list',
	'control_groups.create': 'control_groups_create',
	'control_groups.update': 'control_groups_update',
	'control_groups.delete': 'control_groups_delete',
	'document_categories.list': 'document_categories_list',
	'document_categories.create': 'document_categories_create',
	'document_categories.update': 'document_categories_update',
	'document_categories.delete': 'document_categories_delete',
	'answer_categories.list': 'answer_categories_list',
	'answer_categories.create': 'answer_categories_create',
	'answer_categories.update': 'answer_categories_update',
	'answer_categories.delete': 'answer_categories_delete',
	'documents.list': 'documents_list',
	'documents.get': 'documents_get',
	'documents.create': 'documents_create',
	'documents.update': 'documents_update',
	'documents.set_translations': 'documents_set_translations',
	'documents.set_status': 'documents_set_status',
	'documents.delete': 'documents_delete',
	'documents.upload_file': 'documents_upload_file',
	'documents.delete_file': 'documents_delete_file',
	'answers.list': 'answers_list',
	'answers.get': 'answers_get',
	'answers.search': 'answers_search',
	'answers.record_outcome': 'answers_record_outcome',
	'answers.report_gap': 'answers_report_gap',
	'answers.dismiss_gap': 'answers_dismiss_gap',
	'answers.list_gaps': 'answers_list_gaps',
	'answers.create': 'answers_create',
	'answers.import': 'answers_import',
	'answers.update': 'answers_update',
	'answers.mark_reviewed': 'answers_mark_reviewed',
	'answers.set_auto_send': 'answers_set_auto_send',
	'answers.set_translations': 'answers_set_translations',
	'answers.add_variant': 'answers_add_variant',
	'answers.delete_variant': 'answers_delete_variant',
	'answers.set_references': 'answers_set_references',
	'answers.set_framework_refs': 'answers_set_framework_refs',
	'answers.delete': 'answers_delete',
	'certifications.list': 'certifications_list',
	'certifications.get': 'certifications_get',
	'certifications.create': 'certifications_create',
	'certifications.update': 'certifications_update',
	'certifications.reorder': 'certifications_reorder',
	'certifications.set_translations': 'certifications_set_translations',
	'certifications.delete': 'certifications_delete',
	'subprocessors.list': 'subprocessors_list',
	'subprocessors.get': 'subprocessors_get',
	'subprocessors.create': 'subprocessors_create',
	'subprocessors.update': 'subprocessors_update',
	'subprocessors.set_translations': 'subprocessors_set_translations',
	'subprocessors.delete': 'subprocessors_delete',
	'posture.list': 'posture_list',
	'posture.get': 'posture_get',
	'posture.create': 'posture_create',
	'posture.update': 'posture_update',
	'posture.reorder': 'posture_reorder',
	'posture.set_translations': 'posture_set_translations',
	'posture.delete': 'posture_delete',
	'updates.list': 'updates_list',
	'updates.get': 'updates_get',
	'updates.create': 'updates_create',
	'updates.update': 'updates_update',
	'updates.set_translations': 'updates_set_translations',
	'updates.delete': 'updates_delete',
	'agreements.list': 'agreements_list',
	'agreements.get': 'agreements_get',
	'agreements.create': 'agreements_create',
	'agreements.update': 'agreements_update',
	'agreements.set_translations': 'agreements_set_translations',
	'agreements.create_version': 'agreements_create_version',
	'agreements.set_body': 'agreements_set_body',
	'agreements.publish_version': 'agreements_publish_version',
	'agreements.retire_version': 'agreements_retire_version'
};

/** The registered operations that have a tool, in registry order. */
export function mcpTools(operations: AnyOperation[]): { op: AnyOperation; tool: string }[] {
	return operations.flatMap((op) => {
		const tool = Object.hasOwn(MCP_TOOLS, op.name) ? MCP_TOOLS[op.name] : undefined;
		return tool === undefined ? [] : [{ op, tool }];
	});
}
