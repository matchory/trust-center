import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { defineOperation } from '../../src/lib/server/ops/define';
import {
	getOperation,
	registerOperation,
	registerOperations
} from '../../src/lib/server/ops/registry';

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

	// The dev server re-evaluates `ops/index.ts` on a hot reload while this
	// module keeps its map: the product's set has to replace itself, or every
	// request after an edit answers 500 until a restart.
	it("registering the product's operations again replaces them", () => {
		registerOperations([op('registry_test.product_a'), op('registry_test.product_b')]);
		const again = op('registry_test.product_a');
		expect(() => registerOperations([again])).not.toThrow();
		expect(getOperation('registry_test.product_a')).toBe(again);
		// Gone from the product's set, so gone: a renamed operation must not linger.
		expect(getOperation('registry_test.product_b')).toBeUndefined();
	});

	it('a duplicate inside the product set still throws', () => {
		expect(() =>
			registerOperations([op('registry_test.twice'), op('registry_test.twice')])
		).toThrow(/registry_test.twice/);
	});

	it("the product's set never displaces an operation registered on its own", () => {
		const own = op('registry_test.own');
		registerOperation(own);
		expect(() => registerOperations([op('registry_test.own')])).toThrow(/registry_test.own/);
		expect(getOperation('registry_test.own')).toBe(own);
	});

	it('finds a registered operation by name', () => {
		const registered = op('registry_test.found');
		registerOperation(registered);
		expect(getOperation('registry_test.found')).toBe(registered);
		expect(getOperation('registry_test.missing')).toBeUndefined();
	});
});
