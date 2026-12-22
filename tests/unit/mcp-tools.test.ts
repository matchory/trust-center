import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MCP_TOOLS, mcpTools } from '../../src/lib/server/mcp/tools';
import { listOperations } from '../../src/lib/server/ops/index';

describe('MCP_TOOLS', () => {
	it("the tool names are today's, exactly", () => {
		expect(Object.values(MCP_TOOLS).sort()).toEqual([
			'agreements_create',
			'agreements_create_version',
			'agreements_get',
			'agreements_list',
			'agreements_publish_version',
			'agreements_retire_version',
			'agreements_set_body',
			'agreements_set_translations',
			'agreements_update',
			'answer_categories_create',
			'answer_categories_delete',
			'answer_categories_list',
			'answer_categories_reorder',
			'answer_categories_update',
			'answers_add_variant',
			'answers_create',
			'answers_delete',
			'answers_delete_variant',
			'answers_dismiss_gap',
			'answers_get',
			'answers_import',
			'answers_list',
			'answers_list_gaps',
			'answers_mark_reviewed',
			'answers_record_outcome',
			'answers_reorder',
			'answers_report_gap',
			'answers_search',
			'answers_set_auto_send',
			'answers_set_framework_refs',
			'answers_set_references',
			'answers_set_translations',
			'answers_update',
			'certifications_create',
			'certifications_delete',
			'certifications_get',
			'certifications_list',
			'certifications_reorder',
			'certifications_set_translations',
			'certifications_update',
			'control_groups_create',
			'control_groups_delete',
			'control_groups_list',
			'control_groups_reorder',
			'control_groups_update',
			'controls_create',
			'controls_delete',
			'controls_get',
			'controls_list',
			'controls_reorder',
			'controls_set_translations',
			'controls_update',
			'document_categories_create',
			'document_categories_delete',
			'document_categories_list',
			'document_categories_reorder',
			'document_categories_update',
			'documents_create',
			'documents_delete',
			'documents_delete_file',
			'documents_get',
			'documents_list',
			'documents_pin',
			'documents_reorder',
			'documents_set_status',
			'documents_set_translations',
			'documents_update',
			'documents_upload_file',
			'posture_create',
			'posture_delete',
			'posture_get',
			'posture_list',
			'posture_reorder',
			'posture_set_translations',
			'posture_update',
			'subprocessors_create',
			'subprocessors_delete',
			'subprocessors_get',
			'subprocessors_list',
			'subprocessors_reorder',
			'subprocessors_set_logo',
			'subprocessors_set_translations',
			'subprocessors_update',
			'updates_create',
			'updates_delete',
			'updates_get',
			'updates_list',
			'updates_set_translations',
			'updates_update'
		]);
	});

	it('every tool names a registered operation', () => {
		const registered = new Set(listOperations().map((op) => op.name));
		for (const name of Object.keys(MCP_TOOLS)) expect(registered.has(name), name).toBe(true);
		expect(mcpTools(listOperations())).toHaveLength(Object.keys(MCP_TOOLS).length);
	});

	// `{ not: {} }` is what zod's `never()` publishes, and some clients and
	// generators reject it, so a replaced field is named by the runner instead.
	it('no published input schema names a replaced field or uses `not`', () => {
		for (const { op } of mcpTools(listOperations())) {
			const schema = JSON.stringify(z.toJSONSchema(op.input, { io: 'input' }));
			expect(schema, op.name).not.toContain('"not"');
		}
		const update = listOperations().find((op) => op.name === 'updates.update')!;
		expect(JSON.stringify(z.toJSONSchema(update.input, { io: 'input' }))).not.toContain(
			'subprocessorIds'
		);
	});

	it('pending_actions.get is not a tool', () => {
		expect(MCP_TOOLS).not.toHaveProperty('pending_actions.get');
	});
});
