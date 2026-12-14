import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { defineOperation } from '../../src/lib/server/ops/define';
import { getOperation, registerOperation } from '../../src/lib/server/ops/registry';

const op = (name: string) =>
	defineOperation({
		name,
		title: 'Run test operation',
		summary: 'A test operation.',
		role: 'approver',
		scope: null,
		agent: 'allowed',
		input: z.object({}),
		output: z.object({}),
		run: async () => ({})
	});

// One name, one operation: the name is the MCP tool's name and, in phase 1c,
// the JSON API's route, so two definitions under one name would make which one
// runs depend on import order (operations spec §Operations).
describe('operation registry', () => {
	it('registering a duplicate name throws', () => {
		registerOperation(op('registry_test.duplicate'));
		expect(() => registerOperation(op('registry_test.duplicate'))).toThrow(
			/registry_test.duplicate/
		);
	});

	it('names match /^[a-z_]+\\.[a-z_]+$/', () => {
		expect(() => op('Registry.Test')).toThrow(/name/);
		expect(() => op('registry_test')).toThrow(/name/);
		expect(() => op('registry-test.update')).toThrow(/name/);
		expect(op('registry_test.set_translations').name).toBe('registry_test.set_translations');
	});

	it('finds a registered operation by name', () => {
		const registered = op('registry_test.found');
		registerOperation(registered);
		expect(getOperation('registry_test.found')).toBe(registered);
		expect(getOperation('registry_test.missing')).toBeUndefined();
	});
});
