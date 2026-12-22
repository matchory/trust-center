import { describe, expect, it } from 'vitest';
import { listOperations } from '../../src/lib/server/ops/index';
import { CHECKS, NOT_STORED } from '../../tools/check-bounds.js';

type Check = { table: string; column: string; bound: number; fields: string[] };

/** `<operation>:<path>` to its length bound; a record's keys are `*`. */
function boundedFields(): Map<string, number> {
	const found = new Map<string, number>();
	const walk = (schema: unknown, path: string, op: string) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const def = (schema as any)._zod.def;
		const max = (def.checks ?? [])
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			.map((check: any) => check._zod.def)
			.filter((check: { check: string }) => check.check === 'max_length')
			.map((check: { maximum: number }) => check.maximum);
		if (max.length > 0) found.set(`${op}:${path}`, Math.min(...max));
		switch (def.type) {
			case 'object':
				for (const [key, value] of Object.entries(def.shape)) {
					walk(value, path ? `${path}.${key}` : key, op);
				}
				return;
			case 'optional':
			case 'nullable':
			case 'default':
			case 'prefault':
			case 'readonly':
			case 'nonoptional':
				return walk(def.innerType, path, op);
			case 'pipe':
				return walk(def.in, path, op);
			case 'record':
				return walk(def.valueType, `${path}.*`, op);
			case 'array':
				return walk(def.element, `${path}[]`, op);
		}
	};
	// A read stores nothing. mcp.test.ts holds `readOnly` to the operation's name, so a write cannot
	// claim it to pass here.
	for (const op of listOperations()) if (!op.readOnly) walk(op.input, '', op.name);
	return found;
}

describe('tools/check-bounds.js', () => {
	it('reads every bounded field of the operations, under the same bound', () => {
		const fields = boundedFields();
		const covered = new Map<string, number[]>();
		for (const check of CHECKS as Check[]) {
			for (const field of check.fields)
				covered.set(field, [...(covered.get(field) ?? []), check.bound]);
		}

		const notStored = new Set(NOT_STORED.flatMap((entry) => entry.fields));
		const unchecked = [...fields.keys()].filter(
			(field) => !covered.has(field) && !notStored.has(field)
		);
		const differing = [...fields].filter(([field, bound]) =>
			(covered.get(field) ?? []).some((checked) => checked !== bound)
		);
		expect(unchecked).toEqual([]);
		expect(differing).toEqual([]);
	});

	it('an input not stored as it arrives is bounded within what it becomes', () => {
		const fields = boundedFields();
		const wider = NOT_STORED.flatMap(({ fields: inputs, within }) => {
			if (!within) return [];
			const outer = fields.get(within);
			if (!outer || !(CHECKS as Check[]).some((check) => check.fields.includes(within))) {
				return [`${within} (not checked)`];
			}
			return inputs.filter((input) => (fields.get(input) ?? Infinity) > outer);
		});
		expect(wider).toEqual([]);
	});

	it('names no field the operations do not have', () => {
		const fields = boundedFields();
		expect(fields.get('subprocessors.update:name')).toBe(200);
		expect(fields.get('controls.update:evidence')).toBe(200);
		expect(fields.get('answers.set_translations:translations.*.*')).toBe(20_000);
		expect(fields.get('agreements.set_body:bodies.*')).toBe(200_000);

		const stale = [
			...(CHECKS as Check[]).flatMap((check) => check.fields),
			...NOT_STORED.flatMap((entry) => [...entry.fields, ...(entry.within ? [entry.within] : [])])
		].filter((field) => !fields.has(field));
		expect(stale).toEqual([]);
	});
});
