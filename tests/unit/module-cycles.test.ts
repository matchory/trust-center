import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { importCycles, readModuleGraph, runtimeImports } from '../helpers/module-graph';

const root = fileURLToPath(new URL('../..', import.meta.url));

// Take an entry out once its cycle is gone; never add one.
const REMAINING = [['src/lib/server/access/grants.ts', 'src/lib/server/nda/acceptance.ts']];

describe('import cycles', () => {
	it('src has none at run time but the ones that remain to be broken', () => {
		const graph = readModuleGraph(root);

		expect(graph.get('src/lib/server/ops/run.ts')).toContain('src/lib/server/ops/errors.ts');
		expect(importCycles(graph)).toEqual(REMAINING);
	});

	it('finds a cycle through several modules and a module that imports itself', () => {
		const graph = new Map([
			['a', ['b']],
			['b', ['c', 'd']],
			['c', ['a']],
			['d', []],
			['e', ['e']]
		]);

		expect(importCycles(graph)).toEqual([['a', 'b', 'c'], ['e']]);
	});

	it('counts every import that runs and no import of types alone', () => {
		expect(
			runtimeImports(`
				import a from './a';
				import './b';
				import { type T, c } from './c';
				export * from './d';
				const e = await import('./e');
				import type { F } from './f';
				import { type G } from './g';
				export type { H } from './h';
			`)
		).toEqual(['./a', './b', './c', './d', './e']);
	});
});
